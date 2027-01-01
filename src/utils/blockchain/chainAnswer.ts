import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { LcdError } from "../lcd/lcd.service";

/** Turns the failure of a contract query into the error to answer with. */
export async function orNotFound<T>(answer: Promise<T>, message: string): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof LcdError)) throw error;
    if (error.isContractError) throw new NotFoundException(message);
    throw new ServiceUnavailableException("The blockchain can't be reached");
  }
}

/** For the updates of things that may be gone from the chain: there is nothing to retry. */
export function ignoreNotFound(error: unknown): void {
  if (!(error instanceof NotFoundException)) throw error;
}
