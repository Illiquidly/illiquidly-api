import { CrudRequest, CrudRequestOptions, GetManyDefaultResponse, JoinOptions } from "@rewiko/crud";
import { ParsedRequestParams } from "@rewiko/crud-request";
import { TypeOrmCrudService } from "@rewiko/crud-typeorm";
import { Repository } from "typeorm";
import { TokenStore } from "../../utils-api/token-store.service";
import { RelationLoader } from "./relation-loader";

/**
 * Answers the same requests as TypeOrmCrudService, in two steps: first find the
 * ids of the page, joining only what the filters and the sort use, then load
 * these entities. Their collections are complete, whatever the filters were.
 */
export class PagedCrudService<T extends { id: number }> extends TypeOrmCrudService<T> {
  /** The options of a controller never change, so each gets its loader once. */
  private readonly loaders = new WeakMap<JoinOptions, RelationLoader<T>>();

  constructor(repo: Repository<T>, protected readonly tokens: TokenStore) {
    super(repo);
  }

  async getMany(req: CrudRequest): Promise<GetManyDefaultResponse<T> | T[]> {
    const { parsed, options } = req;
    const builder = await this.createIdsBuilder(parsed, options);
    const result = await this.doGetMany(builder, parsed, options);

    const isPage = !Array.isArray(result);
    const ids = (isPage ? result.data : result).map(({ id }) => id);
    const entities = await this.loadEntities(ids, parsed, options);
    return isPage ? { ...result, data: entities } : entities;
  }

  async getOne(req: CrudRequest): Promise<T> {
    const { parsed, options } = req;
    const builder = await this.createIdsBuilder(parsed, options);
    const found = await builder.getOne();
    if (!found) this.throwNotFoundException(this.alias);
    const [entity] = await this.loadEntities([found.id], parsed, options);
    return entity;
  }

  private createIdsBuilder(parsed: ParsedRequestParams, options: CrudRequestOptions) {
    const join = options.query.join ?? {};
    const filterAliases = new Set(searchFields(parsed.search).map(field => this.aliasOf(field)));
    const sortAliases = new Set(parsed.sort.map(({ field }) => this.aliasOf(field)));

    const needed: JoinOptions = {};
    for (const [path, joinOptions] of Object.entries(join)) {
      const alias = joinOptions.alias ?? path.split(".").pop();
      if (!filterAliases.has(alias) && !sortAliases.has(alias)) continue;
      const names = path.split(".");
      names.forEach((_, i) => {
        const ancestor = names.slice(0, i + 1).join(".");
        needed[ancestor] ??= { ...join[ancestor], select: false };
      });
      // To sort by a column, it has to be selected
      if (sortAliases.has(alias)) needed[path].select = true;
    }

    const sortColumns = parsed.sort.map(({ field }) => field).filter(f => !f.includes("."));
    return this.createBuilder(
      {
        ...parsed,
        fields: ["id", ...sortColumns],
        join: [],
        // Without a tie-break, equal rows could come back on the next page
        sort: [...parsed.sort, { field: "id", order: "ASC" }],
      },
      { ...options, query: { ...options.query, join: inOrder(needed, join) } },
    );
  }

  private async loadEntities(
    ids: number[],
    parsed: ParsedRequestParams,
    options: CrudRequestOptions,
  ): Promise<T[]> {
    if (!ids.length) return [];
    if (parsed.fields.length || parsed.join.length) {
      // The request chooses what to read
      const builder = await this.createBuilder(
        {
          ...parsed,
          search: { id: { $in: ids } } as any,
          limit: ids.length,
          offset: undefined,
          page: undefined,
        },
        options,
      );
      return builder.getMany();
    }

    return this.loadComplete(ids, options.query.join ?? {});
  }

  /** Loads entities with all the relations that the controller asks for, in the order of `ids`. */
  protected loadComplete(ids: number[], join: JoinOptions): Promise<T[]> {
    let loader = this.loaders.get(join);
    if (!loader) {
      const relations = Object.keys(join).filter(path => join[path].select !== false);
      loader = new RelationLoader(this.repo, this.tokens, relations);
      this.loaders.set(join, loader);
    }
    return loader.load(ids);
  }

  /** The alias that TypeOrmCrudService uses for the table of a field. */
  private aliasOf(field: string): string {
    const names = field.split(".");
    if (names.length === 1) return this.alias;
    return names.length === 2 ? names[0] : names[names.length - 2];
  }
}

/** The names of the fields that a search condition uses. */
function searchFields(search: any): string[] {
  if (Array.isArray(search)) return search.flatMap(searchFields);
  if (!search || typeof search !== "object") return [];
  return Object.entries(search).flatMap(([key, value]) =>
    key === "$and" || key === "$or" ? searchFields(value) : [key],
  );
}

/** Joins must come after the joins that they start from, as in the original options. */
function inOrder(joins: JoinOptions, original: JoinOptions): JoinOptions {
  return Object.fromEntries(
    Object.keys(original)
      .filter(path => path in joins)
      .map(path => [path, joins[path]]),
  );
}
