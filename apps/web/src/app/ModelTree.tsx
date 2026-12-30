// Model panel: the items of the edited assembly (grouped), and the model's
// submodels with open / insert / rename / delete.

import { Box, Boxes, ChevronLeft, Eye, EyeOff, FolderOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo } from "react";
import type { Library } from "../library/library";
import { getAssembly, isSubmodelUsed, type Item, MAIN } from "../editor/model";
import { type EditorStore, useEditor } from "../editor/store";
import type { Actions } from "./actions";
import { ask } from "./ask";

interface Props {
  store: EditorStore;
  actions: Actions;
  library: Library;
  touch: boolean;
}

export function ModelTree({ store, actions, library, touch }: Props) {
  const model = useEditor(store, (s) => s.model);
  const editing = useEditor(store, (s) => s.editing);
  const selection = useEditor(store, (s) => s.selection);
  const assembly = getAssembly(model, editing);
  const submodelName = (id: string) => model.submodels.find((s) => s.id === id)?.name ?? "Missing submodel";
  const nameOf = (i: Item) => (i.type === "part" ? (library.parts.get(i.part)?.name ?? i.part) : submodelName(i.submodel));

  const rows = useMemo(() => {
    const out: ({ kind: "group"; id: string; name: string; members: Item[] } | { kind: "item"; item: Item; nested: boolean })[] = [];
    const seen = new Set<string>();
    for (const item of assembly.items) {
      if (item.group) {
        if (seen.has(item.group)) continue;
        seen.add(item.group);
        const members = assembly.items.filter((i) => i.group === item.group);
        out.push({ kind: "group", id: item.group, name: assembly.groups.find((g) => g.id === item.group)?.name ?? "Group", members });
        for (const m of members) out.push({ kind: "item", item: m, nested: true });
      } else out.push({ kind: "item", item, nested: false });
    }
    return out;
  }, [assembly]);

  const click = (id: string, e: React.MouseEvent) => store.select([id], e.shiftKey || e.ctrlKey || e.metaKey || touch ? "toggle" : "replace");

  return (
    <div className="tree">
      {editing !== MAIN && (
        <div className="tree-crumb">
          <button className="btn" onClick={actions.backToMain}>
            <ChevronLeft size={16} /> Main model
          </button>
          <span className="tree-crumb-name">{assembly.name}</span>
        </div>
      )}
      <h3 className="panel-title">
        {editing === MAIN ? "Model" : "Submodel"} <span className="muted">{assembly.items.length === 1 ? "1 item" : `${assembly.items.length} items`}</span>
      </h3>
      <ul className="tree-list">
        {rows.map((r) =>
          r.kind === "group" ? (
            <li key={`g-${r.id}`} className="tree-group">
              <button className="tree-row" onClick={(e) => click(r.members[0]!.id, e)}>
                <Boxes size={15} /> {r.name} <span className="muted">({r.members.length})</span>
              </button>
            </li>
          ) : (
            <li key={r.item.id} className={`${r.nested ? "nested" : ""} ${selection.has(r.item.id) ? "selected" : ""} ${r.item.hidden ? "is-hidden" : ""}`}>
              <button className="tree-row" onClick={(e) => click(r.item.id, e)} onDoubleClick={() => r.item.type === "submodel" && actions.openSubmodel(r.item.submodel)}>
                {r.item.type === "submodel" ? <Boxes size={15} /> : <Box size={15} />}
                <span className="tree-name">{nameOf(r.item)}</span>
                {r.item.type === "part" && <span className="muted tree-code">{r.item.product ?? r.item.part}</span>}
              </button>
              <button className="icon-btn ghost" aria-label={r.item.hidden ? "Show" : "Hide"} onClick={() => actions.setItemHidden(r.item.id, !r.item.hidden)}>
                {r.item.hidden ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </li>
          ),
        )}
        {!assembly.items.length && <li className="muted tree-empty">Parts you place are listed here.</li>}
      </ul>

      <h3 className="panel-title">
        Submodels <span className="muted">{model.submodels.length}</span>
      </h3>
      <ul className="tree-list">
        {model.submodels.map((s) => (
          <li key={s.id} className={editing === s.id ? "selected" : ""}>
            <span className="tree-row static">
              <Boxes size={15} />
              <span className="tree-name">{s.name}</span>
            </span>
            <button className="icon-btn ghost" title="Edit" aria-label={`Edit ${s.name}`} onClick={() => actions.openSubmodel(s.id)}>
              <FolderOpen size={15} />
            </button>
            <button className="icon-btn ghost" title="Insert" aria-label={`Insert ${s.name}`} disabled={editing === s.id} onClick={() => actions.insertSubmodel(s.id, touch)}>
              <Plus size={15} />
            </button>
            <button
              className="icon-btn ghost"
              title="Rename"
              aria-label={`Rename ${s.name}`}
              onClick={() => {
                void ask({ title: "Rename submodel", input: s.name, yes: "Rename", no: "Cancel" }).then((name) => name && actions.renameSubmodel(s.id, name));
              }}
            >
              <Pencil size={15} />
            </button>
            <button className="icon-btn ghost" title="Delete" aria-label={`Delete ${s.name}`} disabled={isSubmodelUsed(model, s.id)} onClick={() => actions.deleteSubmodel(s.id)}>
              <Trash2 size={15} />
            </button>
          </li>
        ))}
        {!model.submodels.length && <li className="muted tree-empty">Select parts and choose Make submodel to use them more than once.</li>}
      </ul>
    </div>
  );
}
