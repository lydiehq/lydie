import type { Operations } from "@lydie/contract";

import type { DbRead, FavoritesRead } from "../ports.ts";
import type { Handlers } from "../runtime.ts";
import { requireDoc, requireLive, unsupported } from "./doc.ts";

function favoritesOf(tx: DbRead): FavoritesRead {
  return tx.favorites ?? unsupported("Favorites");
}

export const favoriteHandlers: Handlers<Operations> = {
  async "favorite.add"(ctx, input) {
    const favorites = ctx.tx.favorites ?? unsupported("Favorites");
    const existing = await favorites.get(input.documentId);
    if (existing) return existing;
    // A page keeps its place among the favorites while it is in the trash, so undo (which gives the
    // id it had) may put it back there.
    const doc = await (input.id ? requireDoc : requireLive)(ctx.tx, input.documentId);
    const favorite = {
      id: input.id ?? ctx.ids.uuid(),
      workspaceId: doc.workspaceId,
      documentId: doc.id,
      createdAt: ctx.now,
    };
    await favorites.insert(favorite);
    ctx.pin({ id: favorite.id });
    ctx.inverse("favorite.remove", { documentId: doc.id });
    return favorite;
  },

  async "favorite.remove"(ctx, input) {
    const favorites = ctx.tx.favorites ?? unsupported("Favorites");
    const existing = await favorites.get(input.documentId);
    if (!existing) return { documentId: input.documentId, removed: false };
    await favorites.remove(input.documentId);
    // The same id puts it back in its place.
    ctx.inverse("favorite.add", { documentId: input.documentId, id: existing.id });
    return { documentId: input.documentId, removed: true };
  },

  async "favorite.list"(ctx, input) {
    return { favorites: await favoritesOf(ctx.tx).list(input.workspaceId) };
  },
};
