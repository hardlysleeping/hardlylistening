export type MenuOrder = Record<string,string[]>;
export function ordered(keys: string[], saved?: string[]): string[];
export interface EditorOptions {
  note: string;
  groups: MenuOrder;
  read(): MenuOrder;
  save(group: string, items: string[]): Promise<void>;
}
export function menuEditor(root: HTMLElement, options: EditorOptions): {update(next:EditorOptions):void};
