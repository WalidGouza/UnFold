import { Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { type Category, api } from "./api";
import { FormDialog } from "./Dialog";
import { Dot } from "./ui";

type Props = { categories: Category[]; onClose: () => void; onSaved: () => void };
type Row = { key: number; id: number | null; name: string; color: string };

export function CategoriesDialog({ categories, onClose, onSaved }: Props) {
  const [rows, setRows] = useState<Row[]>(() => categories.map((category) => ({ ...category, key: category.id })));
  const nextKey = useRef(-1);
  const addButton = useRef<HTMLButtonElement>(null);

  const dirty =
    rows.length !== categories.length || rows.some((row, i) => row.id === null || row.name !== categories[i].name);

  return (
    <FormDialog
      title="Categories"
      dirty={dirty}
      submitLabel="Save categories"
      onSave={() => api.saveCategories(rows.map(({ id, name }) => ({ id, name })))}
      onSaved={onSaved}
      onClose={onClose}
    >
      <ul className="category-rows">
        {rows.map((row) => (
          <li key={row.key}>
            <Dot color={row.color} />
            <input
              aria-label="Category name"
              required
              autoFocus={row.id === null}
              value={row.name}
              onChange={(e) => setRows(rows.map((r) => (r === row ? { ...row, name: e.target.value } : r)))}
            />
            <button
              type="button"
              className="icon"
              aria-label={`Remove ${row.name || "category"}`}
              onClick={() => {
                setRows(rows.filter((r) => r !== row));
                addButton.current!.focus();
              }}
            >
              <Trash2 />
            </button>
          </li>
        ))}
      </ul>
      <div>
        <button
          ref={addButton}
          type="button"
          className="outlined"
          onClick={() => setRows([...rows, { key: nextKey.current--, id: null, name: "", color: "var(--border)" }])}
        >
          <Plus /> Add category
        </button>
      </div>
      <p className="hint">Projects in a category you remove become uncategorized.</p>
    </FormDialog>
  );
}
