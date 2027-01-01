import { FindOptionsWhere, Repository } from "typeorm";
import { Network } from "../blockchain/dto/network.dto";
import { KeyedMutex } from "../concurrency";

type Favorite<K extends string, T> = { id: number; network: Network; user: string } & Record<
  K,
  T[]
>;

/** The list of favorites of each user, in the relation `key` of the favorite entity. */
export class FavoriteList<K extends string, T extends { id: number }> {
  private readonly changes = new KeyedMutex();

  constructor(
    private readonly favorites: Repository<Favorite<K, T>>,
    private readonly items: Repository<T>,
    private readonly key: K,
  ) {}

  add(network: Network, user: string, where: FindOptionsWhere<T>) {
    return this.change(network, user, where, (current, chosen) => {
      const currentIds = new Set(current.map(({ id }) => id));
      return [...current, ...chosen.filter(({ id }) => !currentIds.has(id))];
    });
  }

  set(network: Network, user: string, where: FindOptionsWhere<T>) {
    return this.change(network, user, where, (_, chosen) => chosen);
  }

  /** Undefined if the user never had favorites. */
  async remove(network: Network, user: string, isRemoved: (item: T) => boolean) {
    return this.changes.run(`${network}/${user}`, async () => {
      const favorite = await this.find(network, user);
      if (!favorite) return undefined;
      return this.save(
        favorite,
        favorite[this.key].filter(item => !isRemoved(item)),
      );
    });
  }

  private change(
    network: Network,
    user: string,
    where: FindOptionsWhere<T>,
    combine: (current: T[], chosen: T[]) => T[],
  ) {
    return this.changes.run(`${network}/${user}`, async () => {
      const [favorite, chosen] = await Promise.all([
        this.find(network, user),
        this.items.findBy({ ...where, network } as FindOptionsWhere<T>),
      ]);
      return this.save(
        favorite ?? ({ id: null, network, user } as Favorite<K, T>),
        combine(favorite?.[this.key] ?? [], chosen),
      );
    });
  }

  private find(network: Network, user: string) {
    return this.favorites.findOne({
      relations: { [this.key]: true } as any,
      where: { network, user } as any,
    });
  }

  private async save(favorite: Favorite<K, T>, items: T[]) {
    favorite[this.key] = items as Favorite<K, T>[K];
    await this.favorites.save(favorite as any);
    return favorite;
  }
}
