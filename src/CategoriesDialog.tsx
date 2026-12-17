import { Trash2 } from "lucide-react";
import { useState } from "react";
import { type Category, api } from "./api";
import { FormDialog } from "./Dialog";
import { Field } from "./ui";

type Props = { categories: Category[]; onClose: () => void; onSaved: () => void };

/** Each save makes one change: adds a category, or renames or removes the chosen one. */
export function CategoriesDialog({ categories, onClose, onSaved }: Props) {
  const [chosen, setChosen] = useState<Category | null>(null);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState("");

  function save() {
    if (removing) return api.saveCategories(categories.filter((category) => category !== chosen));
    if (chosen) return api.saveCategories(categories.map((c) => (c === chosen ? { ...c, name } : c)));
    return api.saveCategories([...categories, { id: null, name }]);
  }

  return (
    <FormDialog
      title={removing ? "Remove category?" : "Manage categories"}
      dirty={!removing && name !== (chosen?.name ?? "")}
      danger={removing}
      submitLabel={removing ? "Remove category" : chosen ? "Save category" : "Add category"}
      onSave={save}
      onSaved={onSaved}
      onClose={onClose}
    >
      {removing ? (
        <p>Remove “{chosen!.name}”? Its projects will become uncategorized.</p>
      ) : (
        <>
          {categories.map((category) => (
            <div className="line" key={category.id}>
              <b>{category.name}</b>
              <button
                type="button"
                aria-label={`Rename ${category.name}`}
                onClick={() => {
                  setChosen(category);
                  setName(category.name);
                }}
              >
                Rename
              </button>
              <button
                type="button"
                title={`Delete ${category.name}`}
                aria-label={`Delete ${category.name}`}
                onClick={() => {
                  setChosen(category);
                  setRemoving(true);
                }}
              >
                <Trash2 />
              </button>
            </div>
          ))}
          <Field label={chosen ? `Rename ${chosen.name}` : "New category"}>
            <input required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </>
      )}
    </FormDialog>
  );
}
