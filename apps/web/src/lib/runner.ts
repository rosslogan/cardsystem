export interface MutationRunner {
  busy: boolean;
  /** Runs a mutation, then reloads; rolls back and reports on failure. */
  run: (action: () => Promise<unknown>) => Promise<boolean>;
}
