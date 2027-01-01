import { EntityMetadata, Repository, SelectQueryBuilder } from "typeorm";
import { RelationMetadata } from "typeorm/metadata/RelationMetadata";
import { TokenStore } from "../../utils-api/token-store.service";
import { CW721Token } from "../../utils-api/entities/nft-info.entity";

/** A query that reads one collection of the entity, or the entity itself. */
interface Branch {
  /** The to-one relations that lead to the collection, then the collection */
  path: string[];
  /** To-one relations to read along, as paths from the end of `path` */
  joins: string[][];
}

const ROOT = "root";

/**
 * Loads entities and their relations by id.
 *
 * Joining several collections in one query multiplies their rows, so each of
 * them gets a query of its own. NFTs come from the token store.
 */
export class RelationLoader<T extends { id: number }> {
  private readonly branches: Branch[];
  private readonly tokenPaths: string[][] = [];

  constructor(
    private readonly repository: Repository<T>,
    private readonly tokens: TokenStore,
    /** Relations to load, such as "tradeInfo" and "tradeInfo.coinAssets" */
    relations: string[],
  ) {
    this.branches = this.plan(relations.map(relation => relation.split(".")));
  }

  /** In the order of `ids`. Entities that don't exist are left out. */
  async load(ids: number[]): Promise<T[]> {
    if (!ids.length) return [];
    const [main, ...collections] = await Promise.all(
      this.branches.map(branch => this.loadBranch(branch, ids)),
    );

    const byId = new Map(main.map(entity => [entity.id, entity]));
    collections.forEach((rows, i) => {
      const { path } = this.branches[i + 1];
      const parentPath = path.slice(0, -1);
      const name = path[path.length - 1];
      for (const row of rows) {
        const [target] = follow([byId.get(row.id)], parentPath);
        const [source] = follow([row], parentPath);
        if (target && source) target[name] = source[name];
      }
    });

    const entities = ids.map(id => byId.get(id)).filter(entity => entity);
    await this.fillTokens(entities);
    return entities;
  }

  private loadBranch({ path, joins }: Branch, ids: number[]): Promise<T[]> {
    const builder = this.repository.createQueryBuilder(ROOT).whereInIds(ids);
    let alias = ROOT;
    if (path.length) {
      // Only the ids on the way, as TypeORM needs them to build the entities
      const selection = [`${ROOT}.id`];
      for (const name of path.slice(0, -1)) {
        builder.leftJoin(`${alias}.${name}`, `${alias}_${name}`);
        alias = `${alias}_${name}`;
        selection.push(`${alias}.id`);
      }
      builder.select(selection);
      alias = this.join(builder, path, alias, path[path.length - 1]);
      builder.orderBy(`${alias}.id`);
    }
    for (const join of joins) {
      const parent = [alias, ...join.slice(0, -1)].join("_");
      this.join(builder, [...path, ...join], parent, join[join.length - 1]);
    }
    return builder.getMany();
  }

  private join(
    builder: SelectQueryBuilder<T>,
    path: string[],
    parentAlias: string,
    name: string,
  ): string {
    const alias = `${parentAlias}_${name}`;
    if (this.relation(path).type === CW721Token) {
      builder.leftJoin(`${parentAlias}.${name}`, alias).addSelect(`${alias}.id`);
    } else {
      builder.leftJoinAndSelect(`${parentAlias}.${name}`, alias);
    }
    return alias;
  }

  private async fillTokens(entities: T[]): Promise<void> {
    const places = this.tokenPaths.flatMap(path => {
      const name = path[path.length - 1];
      return follow(entities, path.slice(0, -1)).map(owner => ({ owner, name }));
    });
    const stubs = places.flatMap(({ owner, name }) => owner[name] ?? []);
    const tokens = await this.tokens.findByIds(stubs.map(stub => stub.id));
    for (const { owner, name } of places) {
      const value = owner[name];
      if (Array.isArray(value)) owner[name] = value.map(stub => tokens.get(stub.id));
      else if (value) owner[name] = tokens.get(value.id);
    }
  }

  private plan(relations: string[][]): Branch[] {
    const branches: Branch[] = [{ path: [], joins: [] }];
    // Parents first
    for (const path of [...relations].sort((a, b) => a.length - b.length)) {
      const isInsideToken = this.tokenPaths.some(token => startsWith(path, token));
      if (isInsideToken) continue; // The token store always gives complete tokens

      const relation = this.relation(path);
      const branch = [...branches]
        .sort((a, b) => b.path.length - a.path.length)
        .find(candidate => startsWith(path, candidate.path));
      if (relation.type === CW721Token) this.tokenPaths.push(path);
      if (relation.isManyToOne || relation.isOneToOne) {
        branch.joins.push(path.slice(branch.path.length));
      } else if (branch.path.length) {
        throw new Error(`Can't load ${path.join(".")}: collections inside collections`);
      } else {
        branches.push({ path, joins: [] });
      }
    }
    return branches;
  }

  private relation(path: string[]): RelationMetadata {
    let metadata: EntityMetadata = this.repository.metadata;
    let relation: RelationMetadata;
    for (const name of path) {
      relation = metadata.findRelationWithPropertyPath(name);
      if (!relation) throw new Error(`${metadata.name} has no relation ${name}`);
      metadata = relation.inverseEntityMetadata;
    }
    return relation;
  }
}

function startsWith(path: string[], prefix: string[]): boolean {
  return prefix.every((name, i) => path[i] === name);
}

/** What the relations of `path` lead to, from each of `objects`. */
function follow(objects: any[], path: string[]): any[] {
  return path.reduce(
    (current, name) => current.flatMap(object => object[name] ?? []),
    objects.filter(object => object),
  );
}
