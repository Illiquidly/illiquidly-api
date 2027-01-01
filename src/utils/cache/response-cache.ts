import { createHash } from "crypto";
import { NextFunction, Request, Response } from "express";
import { DataSource } from "typeorm";
import { promisify } from "util";
import { gzip } from "zlib";
import { ByteLru } from "./byte-lru";

const gzipAsync = promisify(gzip);

/** Bounds what a write made by another program, or the clock, can leave stale. */
const MAX_AGE_MS = 2_000;
const MAX_BYTES = 64 * 1024 * 1024;
const MIN_GZIP_BYTES = 1024;
const READ_ONLY_SQL = /^\s*(SELECT|SHOW|START TRANSACTION|SET|ROLLBACK)\b/i;
const COMMIT = /^\s*COMMIT\b/i;

interface Entry {
  generation: number;
  storedAt: number;
  body: Buffer;
  etag: string;
  gzipped?: Promise<Buffer>;
}

/**
 * Keeps the JSON of recent GET responses in memory.
 *
 * Every write that this process makes to the database starts a new generation,
 * and only responses of the current one are served: a client that changes
 * something sees it in its next request. Simultaneous identical requests wait
 * for the first one instead of doing the work again.
 */
export class ResponseCache {
  private generation = 0;
  private readonly entries = new ByteLru<Entry>(MAX_BYTES);
  private readonly pending = new Map<string, Promise<Entry | undefined>>();

  constructor(dataSource: DataSource) {
    this.watchWrites(dataSource);
  }

  readonly middleware = (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== "GET") {
      next();
      return;
    }
    const key = req.originalUrl;
    const entry = this.entries.get(key);
    if (entry && this.isCurrent(entry)) {
      this.send(req, res, entry).catch(next);
      return;
    }

    const pendingKey = `${this.generation} ${key}`;
    const pending = this.pending.get(pendingKey);
    if (!pending) {
      this.record(key, pendingKey, req, res);
      next();
      return;
    }
    pending.then(shared => (shared ? this.send(req, res, shared) : next())).catch(next);
  };

  private isCurrent(entry: Entry): boolean {
    return entry.generation === this.generation && Date.now() - entry.storedAt < MAX_AGE_MS;
  }

  /** Lets the request through, and keeps its body if it turns out to be a success. */
  private record(key: string, pendingKey: string, req: Request, res: Response): void {
    const { generation } = this;
    let settle: (entry?: Entry) => void;
    this.pending.set(pendingKey, new Promise(resolve => (settle = resolve)));
    const finish = (entry?: Entry) => {
      this.pending.delete(pendingKey);
      settle(entry);
    };
    // Also covers responses that aren't JSON, and clients that hang up
    res.once("close", () => finish());

    const json = res.json.bind(res);
    res.json = (value: unknown) => {
      if (res.statusCode !== 200) return json(value);
      const body = Buffer.from(JSON.stringify(value) ?? "");
      const entry: Entry = {
        generation,
        storedAt: Date.now(),
        body,
        etag: `W/"${createHash("sha1").update(body).digest("base64")}"`,
      };
      if (this.isCurrent(entry)) this.entries.set(key, entry, body.length * 1.3);
      finish(entry);
      this.send(req, res, entry).catch(error => res.destroy(error));
      return res;
    };
  }

  private async send(req: Request, res: Response, entry: Entry): Promise<void> {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("ETag", entry.etag);
    res.vary("Accept-Encoding");
    if (req.fresh) {
      res.status(304).end();
      return;
    }
    let { body } = entry;
    if (body.length >= MIN_GZIP_BYTES && req.acceptsEncodings("gzip")) {
      entry.gzipped ??= gzipAsync(body, { level: 4 });
      body = await entry.gzipped;
      res.setHeader("Content-Encoding", "gzip");
    }
    res.setHeader("Content-Length", body.length);
    res.status(200).end(body);
  }

  /** Every statement goes through a query runner, those of transactions included. */
  private watchWrites(dataSource: DataSource): void {
    const createQueryRunner = dataSource.createQueryRunner.bind(dataSource);
    dataSource.createQueryRunner = mode => {
      const runner = createQueryRunner(mode);
      const query = runner.query.bind(runner);
      runner.query = async (sql: string, ...rest: any[]) => {
        if (READ_ONLY_SQL.test(sql)) return query(sql, ...rest);
        let result: any;
        try {
          result = await query(sql, ...rest);
          return result;
        } finally {
          const changedNothing = (result?.raw ?? result)?.affectedRows === 0;
          // A commit reports no rows, but it is what makes the changes visible
          if (!changedNothing || COMMIT.test(sql)) this.generation++;
        }
      };
      return runner;
    };
  }
}
