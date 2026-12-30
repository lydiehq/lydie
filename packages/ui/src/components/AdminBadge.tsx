// Marks what only Lydie admins see (features that are not out yet), so an admin can tell it from
// what everyone has.
export function AdminBadge({ className }: { className?: string }) {
  return (
    <span
      data-admin-badge=""
      title="Only Lydie admins see this"
      className={`shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] leading-none font-medium text-amber-700 ${className ?? ""}`}
    >
      Admin
    </span>
  );
}
