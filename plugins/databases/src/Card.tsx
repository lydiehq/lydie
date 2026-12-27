// A row as a card on the board: optional cover, title and the view's visible properties.
import { useImageUrl, useQuery } from "@lydie/plugin-api";
import {
  ButtonValue,
  isEmptyValue,
  isUrlLike,
  isUuid,
  PropertyValueView,
  relatedRows,
  rowValue,
} from "@lydie/plugin-api/databases";
import type { ViewLayout, ViewRow } from "@lydie/plugin-api/databases";
import { memo } from "react";

import { useViewContext } from "./context.tsx";
import { CoverObject } from "./CoverObject.tsx";
import type { CoverStyle } from "./CoverObject.tsx";
import { FRESH_ROW, useFreshRow } from "./fresh-row.ts";
import type { Column } from "./view-model.ts";

export const Card = memo(function Card({
  row,
  columns,
  coverHeight = 0,
}: {
  row: ViewRow;
  columns: readonly Column[];
  coverHeight?: number;
}) {
  const { view } = useViewContext();
  const cover = view.config.layout.cover;
  const fresh = useFreshRow(row);
  return (
    <div
      data-fresh={fresh || undefined}
      className={`flex flex-col overflow-hidden rounded-[inherit] ${fresh ? FRESH_ROW : ""}`}
    >
      {cover && coverHeight > 0 && (
        <div className="shrink-0 overflow-hidden bg-gray-50" style={{ height: coverHeight }}>
          {view.config.layout.coverStyle === "book" ||
          view.config.layout.coverStyle === "cassette" ? (
            <ObjectCover row={row} cover={cover} style={view.config.layout.coverStyle} />
          ) : cover.type === "property" ? (
            <PropertyCover
              row={row}
              propertyId={cover.propertyId}
              fit={view.config.layout.coverFit ?? "cover"}
            />
          ) : (
            <PageCover rowId={row.id} fit={view.config.layout.coverFit ?? "cover"} />
          )}
        </div>
      )}
      <div className="flex flex-col gap-1.5 p-2.5">
        <span className="text-sm leading-snug font-medium break-words text-gray-900">
          {row.title || <span className="text-gray-400">Untitled</span>}
        </span>
        {columns.slice(1).map((column) => {
          const value = rowValue(column.property, row);
          if (column.property.type === "button") {
            return (
              <div key={column.property.id} className="flex min-w-0">
                <ButtonValue property={column.property} rowId={row.id} />
              </div>
            );
          }
          if (isEmptyValue(value) && column.property.type !== "checkbox") return null;
          return (
            <div
              key={column.property.id}
              className="flex min-w-0 text-xs"
              title={column.property.name}
            >
              <PropertyValueView
                property={column.property}
                value={value}
                related={relatedRows(column.property, row)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
});

// A cover from a files property: an http(s) URL as is, or an attachment by id (anything else,
// such as a file name typed by hand, shows nothing).
function useCoverValueUrl(item: string | null): string | null {
  return useImageUrl(item && (isUrlLike(item) || isUuid(item)) ? item : null);
}

// The card image drawn as a book or a cassette (`layout.coverStyle`); also a list row's.
export function ObjectCover({
  row,
  cover,
  style,
  size = "card",
}: {
  row: ViewRow;
  cover: NonNullable<ViewLayout["cover"]>;
  style: CoverStyle;
  size?: "card" | "row";
}) {
  const { definition } = useViewContext();
  const property =
    cover.type === "property"
      ? definition.properties.find((p) => p.id === cover.propertyId)
      : undefined;
  const value = property ? rowValue(property, row) : null;
  const first = Array.isArray(value) ? ((value[0] as string | undefined) ?? null) : null;
  const fromProperty = useCoverValueUrl(first);
  const { data } = useQuery(
    "doc.get",
    cover.type === "pageContent" ? { id: row.id, includeBody: true } : null,
  );
  const fromPage = useImageUrl(MARKDOWN_IMAGE.exec(data[0]?.body?.markdown ?? "")?.[1] ?? null);
  return (
    <CoverObject
      style={style}
      size={size}
      src={cover.type === "property" ? fromProperty : fromPage}
      title={row.title}
    />
  );
}

function PropertyCover({
  row,
  propertyId,
  fit,
}: {
  row: ViewRow;
  propertyId: string;
  fit: string;
}) {
  const { definition } = useViewContext();
  const property = definition.properties.find((p) => p.id === propertyId);
  const value = property ? rowValue(property, row) : null;
  const first = Array.isArray(value) ? ((value[0] as string | undefined) ?? null) : null;
  const url = useCoverValueUrl(first);
  return url ? (
    <img
      src={url}
      alt=""
      className={`size-full ${fit === "contain" ? "object-contain" : "object-cover"}`}
    />
  ) : null;
}

const MARKDOWN_IMAGE = /!\[[^\]]*\]\(([^)\s]+)/;

function PageCover({ rowId, fit }: { rowId: string; fit: string }) {
  const { data } = useQuery("doc.get", { id: rowId, includeBody: true });
  const markdown = data[0]?.body?.markdown ?? "";
  const found = MARKDOWN_IMAGE.exec(markdown)?.[1] ?? null;
  const src = useImageUrl(found);
  if (!found) {
    const text = markdown.replace(/^---[\s\S]*?---\s*/, "").slice(0, 280);
    return <p className="p-2 text-[10px] leading-snug whitespace-pre-wrap text-gray-500">{text}</p>;
  }
  return src ? (
    <img
      src={src}
      alt=""
      className={`size-full ${fit === "contain" ? "object-contain" : "object-cover"}`}
    />
  ) : null;
}
