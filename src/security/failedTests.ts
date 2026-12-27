import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';

/**
 * Which tests a run says failed, and how often it says so.
 *
 * `undefined` is "could not be read", which is never the same as none.
 */
export type FailedTests = ReadonlyMap<string, number>;

/** How runners name a failure. What varies between two runs, a line number or a duration, is left out. */
const FAILURES: Array<(line: string) => string | undefined> = [
  // go test. A package line has no test name when the package did not build.
  line => match(line, /^\s*--- FAIL: (\S+)/) ?? match(line, /^FAIL\s+(\S+(?: \[[^\]]+\])?)/),
  // pytest's summary; unittest
  line => match(line, /^(?:FAILED|ERROR) (\S+\.py.*?)(?: - .*)?$/) ?? match(line, /^((?:FAIL|ERROR): \S+ \([^)]*\))/),
  // jest, vitest
  line => match(line, /^\s*(● .+)$/) ?? match(line, /^\s*FAIL\s+(\S.*?)(?: \(?[\d.]+ ?m?s\)?)?$/),
  // node --test, TAP, and other runners that mark a failure with a cross
  line => match(line, /^\s*[✖✗×✕] (.+?)(?: \(?[\d.]+ ?m?s\)?)?$/) ?? match(line, /^\s*not ok \d+ - (.+)$/),
  // mocha
  line => match(line, /^\s+\d+\) (.+?):?$/),
  // cargo; rspec
  line => match(line, /^test (\S+) \.\.\. FAILED$/) ?? match(line, /^rspec (\S+?):\d+/),
  // tsc, alone or through ts-jest; cargo's compiler
  line => match(line, /^\s*(\S+?)(?:\(\d+,\d+\)|:\d+:\d+)(?::| -) (error TS\d+: .+)$/) ?? match(line, /^(error(?:\[E\d+\])?: .+)$/),
];

/** Past this, a list is not something to compare. */
const MAX_NAMES = 5_000;

/** Reads the whole output as it arrives: what is kept of a long one can lack the names. */
export class FailedTestReader {
  private readonly decoder = new StringDecoder('utf8');
  private readonly names = new Map<string, number>();
  private rest = '';
  private overflow = false;

  /** `roots` are spellings of the directory the run was in, which differs between the two runs. */
  constructor(private readonly roots: string[]) {}

  readonly read = (chunk: Buffer): void => {
    const lines = (this.rest + this.decoder.write(chunk)).split(/\r?\n/);
    // A line that never ends is not a test name.
    this.rest = lines.pop()!.slice(0, 10_000);
    for (const line of lines) this.line(line);
  };

  done(): FailedTests | undefined {
    this.line(this.rest);
    this.rest = '';
    return this.overflow || !this.names.size ? undefined : this.names;
  }

  private line(raw: string): void {
    let line = stripVTControlCharacters(raw);
    if (line.length > 10_000) return;
    for (const root of this.roots) line = line.replaceAll(root, '.');
    for (const read of FAILURES) {
      const name = read(line);
      if (name === undefined) continue;
      this.names.set(name, (this.names.get(name) ?? 0) + 1);
      this.overflow ||= this.names.size > MAX_NAMES;
      return;
    }
  }
}

/** The failures in `after` that `before` does not have, or has fewer of. */
export function newlyFailed(before: FailedTests, after: FailedTests): string[] {
  return [...after].filter(([name, count]) => count > (before.get(name) ?? 0)).map(([name]) => name);
}

function match(line: string, pattern: RegExp): string | undefined {
  const found = pattern.exec(line);
  return found ? found.slice(1).filter(Boolean).join(' ') : undefined;
}
