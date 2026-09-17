"use client";
import { deleteRecipe } from "@/lib/services/manufacturing";
import { RowActions, type RowAction } from "@/components/ui/RowActions";

export function RecipeRowActions({ id, name, can }: { id: number; name: string; can: { update: boolean; create: boolean; produce: boolean; del: boolean } }) {
  const items: RowAction[] = [
    ...(can.produce ? [{ kind: "link", icon: "adjust", title: "Produce with this recipe", href: `/manufacturing/productions/new?recipe=${id}`, tone: "green" } as const] : []),
    ...(can.update ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/manufacturing/recipes/${id}` } as const] : []),
    ...(can.create ? [{ kind: "link", icon: "doc", title: "Duplicate", href: `/manufacturing/recipes/new?from=${id}` } as const] : []),
    ...(can.del ? [{ kind: "action", icon: "ban", title: "Delete", tone: "red", confirm: { title: "Delete recipe", message: `Delete "${name}"? Past productions keep their data.`, label: "Delete" }, run: () => deleteRecipe({ id }), done: "Recipe deleted" } as const] : []),
  ];
  return <RowActions items={items} />;
}
