import { CallHandler } from "@nestjs/common";
import { from, Observable } from "rxjs";
import { switchMap } from "rxjs/operators";

/** Converts the entities of a CRUD response, be it a page, a list or a single one. */
export function mapResult<T, R>(
  next: CallHandler,
  convert: (entity: T) => R | Promise<R>,
): Observable<any> {
  return next.handle().pipe(switchMap(result => from(convertResult(result, convert))));
}

async function convertResult<T, R>(
  result: any,
  convert: (entity: T) => R | Promise<R>,
): Promise<any> {
  if (Array.isArray(result)) return Promise.all(result.map(convert));
  if (!result.data) return [await convert(result)];
  const { data, ...page } = result;
  return { data: await Promise.all(data.map(convert)), ...page };
}
