export type Sites = { generation: string; origins: string[] };
export interface Handoff {
  connect(): Promise<boolean>;
  sites(): Sites | undefined;
  open(generation: string, url: string): Promise<boolean>;
  focus(): Promise<boolean>;
  close(): void;
}
export function createHandoff(changed: () => void): Handoff;
export const name: 'miaogit-desktop';
export function apply(ctx: { provide(name: 'miaogitDesktop', value: { createHandoff: typeof createHandoff }): void }): void;
