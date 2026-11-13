/**
 * The responsive contract between the chat list and the main pane.
 *
 * One window, two panes, and on a phone the list is the one that gives way —
 * but "gives way" used to mean two different things at two widths. Below `md`
 * the list was replaced by whatever the main pane showed; at `md` and up it
 * was a permanent 340px column that no pane could ever reclaim.
 *
 * Music and Games are panes you DO things in, not lists you glance at beside a
 * conversation, and a pool table is 2:1 while a phone held sideways is already
 * ≥768px wide — so that column cost the board a third of the felt exactly when
 * every pixel of felt mattered. An immersive pane therefore takes the whole
 * window at every width (each keeps its own back arrow, and the shell keeps
 * its history entry, so nothing is trapped in there). A thread still opens
 * beside the list, because a conversation next to the list is the desktop's
 * whole point.
 *
 * It lives here rather than inline in the shell's JSX because the rule is easy
 * to half-apply — dropping `md:flex` everywhere would break the desktop chat,
 * and keeping it everywhere is the bug this fixes.
 */
export function chatListClass({
  showList,
  immersive,
}: {
  /** The list is the only pane: nothing is open in the main pane. */
  showList: boolean;
  /** Music or Games has taken the main pane over. */
  immersive: boolean;
}): string {
  // On a phone the list is either the whole pane or gone.
  const own = showList ? "flex w-full " : "hidden ";
  // At md+ it is a column beside the main pane — unless a pane owns the window.
  const column = immersive ? "" : "md:flex md:w-[var(--chat-list-width,340px)] ";
  return `${own}${column}h-full shrink-0 flex-col border-e border-line bg-panel`;
}
