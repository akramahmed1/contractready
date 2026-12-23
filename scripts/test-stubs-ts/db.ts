/** Test stub: email templates must never touch a database in unit tests. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getDb(): any {
  throw new Error("getDb is stubbed out in unit tests");
}
