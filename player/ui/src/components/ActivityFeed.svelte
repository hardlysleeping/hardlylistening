<script lang="ts">
  import type {
    DayItem,
    ShareItem,
    ShareSummary,
    ShareThread,
    SocialEntry,
    SocialItem,
    SocialMember,
  } from "../lib/hardly/social";
  import {
    mergeShareThread,
    playSharedTrack,
    shareWhen,
  } from "../lib/hardly/shareUi";
  import type { Library } from "../lib/library/store.svelte";
  import type { Song, Playlist } from "../lib/subsonic";
  import { incognitoIcon } from "../lib/ui/icons";
  import { socialPreferences } from "../lib/app/socialPrefs.svelte";
  import MemberProfile from "./MemberProfile.svelte";

  let { items, query = "", library, onplay, onplaylist }: {
    items: SocialItem[];
    query?: string;
    library: Library;
    onplay: (song: Song) => void | Promise<unknown>;
    onplaylist: (id: string) => Promise<Playlist | null>;
  } = $props();
  let selectedMember = $state<SocialMember | null>(null);
  let previousScroll = 0;

  function openMember(member: SocialMember): void {
    previousScroll = window.scrollY;
    selectedMember = member;
    window.scrollTo(0, 0);
  }

  function closeMember(): void {
    selectedMember = null;
    requestAnimationFrame(() => window.scrollTo(0, previousScroll));
  }
  let expanded = $state<Record<string, boolean>>({});
  let revealed = $state<Record<string, boolean>>({});

  const shareSupported = $derived(socialPreferences.enabled && library.shareSupport() === "available");
  let openShares = $state<Record<number, boolean>>({});
  let drafts = $state<Record<number, string>>({});
  let threads = $state<Record<number, ShareThread>>({});
  let summaries = $state<Record<number, ShareSummary>>({});
  let threadBusy = $state<Record<number, boolean>>({});
  let commentBusy = $state<Record<number, boolean>>({});
  let voteBusy = $state<Record<number, boolean>>({});
  let likeBusy = $state<Record<number, boolean>>({});
  let edits = $state<Record<number, string>>({});
  let editBusy = $state<Record<number, boolean>>({});
  let confirmDelete = $state<Record<number, boolean>>({});
  let shareError = $state<Record<number, string>>({});
  let actionError = $state("");

  function without<T>(record: Record<number, T>, id: number): Record<number, T> {
    const next = { ...record };
    delete next[id];
    return next;
  }

  function summaryOf(item: ShareItem): ShareSummary {
    return summaries[item.id] ?? item.summary;
  }

  function threadOf(id: number): ShareThread | null {
    return threads[id] ?? null;
  }

  function setShareError(id: number, message: string): void {
    shareError = message ? { ...shareError, [id]: message } : without(shareError, id);
  }

  function errorText(failure: unknown, fallback: string): string {
    return failure instanceof Error ? failure.message : fallback;
  }

  function setDraft(id: number, value: string): void {
    drafts = value ? { ...drafts, [id]: value } : without(drafts, id);
  }

  function setEdit(id: number, value: string): void {
    edits = { ...edits, [id]: value };
  }

  async function loadThread(id: number, after = 0): Promise<void> {
    if (threadBusy[id]) return;
    threadBusy = { ...threadBusy, [id]: true };
    setShareError(id, "");
    try {
      const page = await library.shareComments(id, after);
      if (!page) throw new Error("Comments are unavailable.");
      threads = { ...threads, [id]: mergeShareThread(threadOf(id), page, after) };
      summaries = { ...summaries, [id]: page.summary };
    } catch (failure) {
      setShareError(id, errorText(failure, "Comments could not be loaded."));
    } finally {
      threadBusy = { ...threadBusy, [id]: false };
    }
  }

  async function toggleThread(item: ShareItem): Promise<void> {
    const open = !openShares[item.id];
    openShares = open ? { ...openShares, [item.id]: true } : without(openShares, item.id);
    if (open) await loadThread(item.id, 0);
  }

  async function vote(item: ShareItem, value: -1 | 0 | 1): Promise<void> {
    if (voteBusy[item.id]) return;
    voteBusy = { ...voteBusy, [item.id]: true };
    setShareError(item.id, "");
    try {
      const answer = await library.reactToShare(item.id, value);
      if (!answer) throw new Error("Sharing to Activity is not available on this server.");
      summaries = { ...summaries, [item.id]: answer.summary };
    } catch (failure) {
      setShareError(item.id, errorText(failure, "Could not save that vote."));
    } finally {
      voteBusy = { ...voteBusy, [item.id]: false };
    }
  }

  async function submitComment(id: number): Promise<void> {
    const body = (drafts[id] ?? "").trim();
    if (!body || commentBusy[id]) return;
    commentBusy = { ...commentBusy, [id]: true };
    setShareError(id, "");
    try {
      const answer = await library.commentOnShare(id, body);
      if (!answer) throw new Error("Comments are unavailable.");
      drafts = without(drafts, id);
      summaries = { ...summaries, [id]: answer.summary };
      await loadThread(id, 0);
    } catch (failure) {
      setShareError(id, errorText(failure, "The comment could not be saved."));
    } finally {
      commentBusy = { ...commentBusy, [id]: false };
    }
  }

  async function likeComment(shareId: number, commentId: number): Promise<void> {
    if (likeBusy[commentId]) return;
    likeBusy = { ...likeBusy, [commentId]: true };
    setShareError(shareId, "");
    try {
      const answer = await library.likeShareComment(shareId, commentId);
      if (!answer) throw new Error("Comments are unavailable.");
      summaries = { ...summaries, [shareId]: answer.summary };
      await loadThread(shareId, 0);
    } catch (failure) {
      setShareError(shareId, errorText(failure, "The like could not be saved."));
    } finally {
      likeBusy = { ...likeBusy, [commentId]: false };
    }
  }

  async function saveEdit(shareId: number, commentId: number): Promise<void> {
    const body = (edits[commentId] ?? "").trim();
    if (!body || editBusy[commentId]) return;
    editBusy = { ...editBusy, [commentId]: true };
    setShareError(shareId, "");
    try {
      const answer = await library.commentOnShare(shareId, body, commentId, false);
      if (!answer) throw new Error("Comments are unavailable.");
      edits = without(edits, commentId);
      summaries = { ...summaries, [shareId]: answer.summary };
      await loadThread(shareId, 0);
    } catch (failure) {
      setShareError(shareId, errorText(failure, "The comment could not be saved."));
    } finally {
      editBusy = { ...editBusy, [commentId]: false };
    }
  }

  async function removeComment(shareId: number, commentId: number): Promise<void> {
    if (editBusy[commentId]) return;
    editBusy = { ...editBusy, [commentId]: true };
    setShareError(shareId, "");
    try {
      const answer = await library.commentOnShare(shareId, "", commentId, true);
      if (!answer) throw new Error("Comments are unavailable.");
      confirmDelete = without(confirmDelete, commentId);
      summaries = { ...summaries, [shareId]: answer.summary };
      await loadThread(shareId, 0);
    } catch (failure) {
      setShareError(shareId, errorText(failure, "The comment could not be deleted."));
    } finally {
      editBusy = { ...editBusy, [commentId]: false };
    }
  }

  async function playShare(item: ShareItem): Promise<void> {
    actionError = "";
    try {
      await playSharedTrack(item, (id) => library.profileSong(id), onplay);
    } catch (failure) {
      actionError = errorText(failure, "This song is unavailable in your library.");
    }
  }

  function symbol(icon: string): string {
    return ({ music: "♫", headphones: "🎧", star: "★", sun: "☀", moon: "☾" } as Record<string, string>)[icon] || "♫";
  }

  function dayLabel(day: string): string {
    const at = new Date(day + "T00:00:00");
    if (Number.isNaN(at.getTime())) return day;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const nights = Math.round((today.getTime() - at.getTime()) / 86400000);
    if (nights === 0) return "Today";
    if (nights === 1) return "Yesterday";
    return at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  }

  function summary(card: DayItem): string {
    const c = card.counts;
    const parts: string[] = [];
    if (c.listen) parts.push(`${c.listen} song${c.listen === 1 ? "" : "s"} played`);
    if (c.add) parts.push(`${c.add} added`);
    if (c.playlist) parts.push(`${c.playlist} playlist${c.playlist === 1 ? "" : "s"}`);
    const other = card.groups.other ?? [];
    if (other.some((entry) => entry.kind === "join")) parts.push("joined");
    const renames = other.filter((entry) => entry.kind === "name").length;
    if (renames) parts.push(`${renames} rename${renames === 1 ? "" : "s"}`);
    return parts.join(" · ");
  }

  function timeLeft(expiresAt: number): string {
    const seconds = Math.max(0, expiresAt - Date.now() / 1000);
    return seconds >= 3600 ? `${Math.ceil(seconds / 3600)}h left` : `${Math.ceil(seconds / 60)}m left`;
  }

  function matches(item: SocialItem): boolean {
    const search = query.toLowerCase().trim();
    if (!search) return true;
    const fields = [item.member?.name];
    if (item.kind === "boost" || item.kind === "share") {
      fields.push(item.track?.title, item.track?.artist);
    } else {
      for (const entry of Object.values(item.groups).flat()) {
        fields.push(entry.title, entry.detail, entry.track?.title, entry.track?.artist);
      }
    }
    return fields.some((field) => field?.toLowerCase().includes(search));
  }
  const shown = $derived(items.filter(matches));

  function itemKey(item: SocialItem): string {
    if (item.kind === "share") return `share|${item.id}`;
    if (item.kind === "boost") return `boost|${item.member?.id ?? ""}|${item.ts}`;
    return `day|${item.member.id}|${item.day}`;
  }

  function groups(card: DayItem): { name: string; rows: SocialEntry[] }[] {
    return [
      { name: `${card.counts.listen || 0} played`, rows: card.groups.listen ?? [] },
      { name: `${card.counts.add || 0} added`, rows: card.groups.add ?? [] },
      { name: `${card.counts.playlist || 0} playlist${card.counts.playlist === 1 ? "" : "s"}`, rows: card.groups.playlist ?? [] },
      { name: "Account", rows: (card.groups.other ?? []).filter((entry) => ["join", "name"].includes(entry.kind)) },
    ].filter((group) => group.rows.length);
  }
</script>

{#if selectedMember}
  <MemberProfile member={selectedMember} {library} {onplay} {onplaylist} onclose={closeMember} />
{:else}
{#if actionError}<p class="hint" role="alert">{actionError}</p>{/if}
{#each shown as item (itemKey(item))}
  {#if item.kind === "boost"}
    <div class="actrow actboost">
      <div class="actline">⚡ {#if item.member?.id}
        <button type="button" class="actwho" onclick={() => openMember(item.member!)}>{symbol(item.member.icon)} {item.member.name || "Someone"}</button>
      {:else}<span class="actwho">Someone</span>{/if} boosted <b>{item.track?.title || "a song"}</b>{item.track?.artist ? " — " + item.track.artist : ""}</div>
      <div class="acttime">Pinned at the top · {timeLeft(item.expiresAt)}</div>
    </div>
  {:else if item.kind === "share"}
    <div class="actrow actshare" data-share-id={item.id}>
      <div class="actline">
        {#if item.member?.id}
          <button type="button" class="actwho" onclick={() => openMember(item.member!)}>{symbol(item.member.icon)} {item.member.name || "Someone"}</button>
        {:else}<span class="actwho">{item.member?.name || "Someone"}</span>{/if}
        shared {#if item.track}
          <button type="button" class="actshare-track" aria-label={`Play ${item.track.title} by ${item.track.artist}`} onclick={() => void playShare(item)}><b>{item.track.title || "a song"}</b>{item.track.artist ? ` — ${item.track.artist}` : ""}</button>
        {:else}<b>a song</b>{/if}
      </div>
      <div class="actshare-meta">
        <span class="acttime">{shareWhen(item)}</span>
        {#if shareSupported}
          {@const myVote = Number(summaryOf(item).vote || 0)}
          <span class="actshare-actions" role="group" aria-label="Share reactions">
            <button type="button" class="actshare-vote up" class:on={myVote === 1} aria-label="Vote up" title="Vote up" aria-pressed={myVote === 1} disabled={!!voteBusy[item.id]} onclick={() => void vote(item, 1)}>▲</button>
            <b class="actshare-score">{summaryOf(item).score}</b>
            <button type="button" class="actshare-vote down" class:on={myVote === -1} aria-label="Vote down" title="Vote down" aria-pressed={myVote === -1} disabled={!!voteBusy[item.id]} onclick={() => void vote(item, -1)}>▼</button>
            {#if myVote !== 0}
              <button type="button" class="actshare-clear" title="Clear your vote" disabled={!!voteBusy[item.id]} onclick={() => void vote(item, 0)}>Clear</button>
            {/if}
          </span>
        {/if}
      </div>
      {#if shareError[item.id]}<p class="hint actshare-error" role="alert">{shareError[item.id]}</p>{/if}
      {#if shareSupported}
        <div class="actshare-thread">
          <button type="button" class="actshare-thread-toggle" aria-expanded={!!openShares[item.id]} onclick={() => void toggleThread(item)}>Comments ({summaryOf(item).comments})</button>
          {#if openShares[item.id]}
            <div class="social-body">
              <small>Plain text only.</small>
              {#if threadBusy[item.id] && !threadOf(item.id)}
                <small>Loading comments…</small>
              {/if}
              {#each threadOf(item.id)?.items ?? [] as comment (comment.id)}
                <div class="actcomment">
                  <div class="actcomment-head">
                    {#if comment.member.id}
                      <button type="button" class="actwho" onclick={() => openMember(comment.member)}>{symbol(comment.member.icon)} {comment.member.name || "Someone"}</button>
                    {:else}<span class="actwho">{comment.member.name || "Someone"}</span>{/if}
                    <small>{comment.createdAt}</small>
                  </div>
                  {#if edits[comment.id] !== undefined}
                    <textarea maxlength="2000" aria-label="Edit comment" value={edits[comment.id]} oninput={(event) => setEdit(comment.id, event.currentTarget.value)}></textarea>
                    <div class="actcomment-actions">
                      <button type="button" disabled={!!editBusy[comment.id] || !(edits[comment.id] ?? "").trim()} onclick={() => void saveEdit(item.id, comment.id)}>Save</button>
                      <button type="button" disabled={!!editBusy[comment.id]} onclick={() => edits = without(edits, comment.id)}>Cancel</button>
                    </div>
                  {:else}
                    <p class="actcomment-body">{comment.body}</p>
                    <div class="actcomment-actions">
                      <button type="button" class="comment-like" class:on={comment.liked} aria-pressed={comment.liked} aria-label={comment.liked ? "Unlike this comment" : "Like this comment"} disabled={!!likeBusy[comment.id]} onclick={() => void likeComment(item.id, comment.id)}>{comment.liked ? "♥" : "♡"}{comment.likes ? ` ${comment.likes}` : ""}</button>
                      {#if comment.canEdit}
                        <button type="button" disabled={!!editBusy[comment.id]} onclick={() => edits = { ...edits, [comment.id]: comment.body }}>Edit</button>
                        {#if confirmDelete[comment.id]}
                          <button type="button" class="destructive" disabled={!!editBusy[comment.id]} onclick={() => void removeComment(item.id, comment.id)}>Confirm delete</button>
                          <button type="button" disabled={!!editBusy[comment.id]} onclick={() => confirmDelete = without(confirmDelete, comment.id)}>Cancel</button>
                        {:else}
                          <button type="button" disabled={!!editBusy[comment.id]} onclick={() => confirmDelete = { ...confirmDelete, [comment.id]: true }}>Delete</button>
                        {/if}
                      {/if}
                    </div>
                  {/if}
                </div>
              {/each}
              {#if threadOf(item.id) && !threadOf(item.id)!.items.length && !threadBusy[item.id]}
                <small>No comments yet.</small>
              {/if}
              {#if threadOf(item.id)?.nextAfter}
                <button type="button" class="social-more" disabled={!!threadBusy[item.id]} onclick={() => void loadThread(item.id, threadOf(item.id)?.nextAfter ?? 0)}>{threadBusy[item.id] ? "Loading…" : "More comments"}</button>
              {/if}
              <textarea maxlength="2000" aria-label="New comment" placeholder="Add a comment…" value={drafts[item.id] ?? ""} oninput={(event) => setDraft(item.id, event.currentTarget.value)}></textarea>
              <button type="button" disabled={!!commentBusy[item.id] || !(drafts[item.id] ?? "").trim()} onclick={() => void submitComment(item.id)}>Post comment</button>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {:else}
    {@const key = item.member.id + "|" + item.day}
    <div class="actrow actday" class:open={expanded[key]}>
      <div class="acttop">
        {#if item.member.id}
          <button class="actwho" type="button" onclick={() => openMember(item.member)}>{symbol(item.member.icon)} {item.member.name || "Someone"}</button>
        {:else}<span class="actwho">Someone</span>{/if}
        <button class="actexpand" type="button" aria-expanded={!!expanded[key]} onclick={() => expanded[key] = !expanded[key]}>
          <span class="actsum">{summary(item)}</span>
          <span class="actwhen">{dayLabel(item.day)}</span>
          <span class="actchev" aria-hidden="true">▾</span>
        </button>
      </div>
      {#if expanded[key]}
        <div class="actbody">
          {#each groups(item) as group (group.name)}
            {@const groupKey = key + "|" + group.name}
            <div class="actgroup">
              <div class="actghead">{group.name}</div>
              <ul class="actitems">
                {#each group.rows.slice(0, revealed[groupKey] ? undefined : 5) as row, index (index)}
                  <li>
                    {#if row.track}{#if row.kind === "listen" && row.incognito}{@html incognitoIcon()} {/if}<b>{row.track.title || "Untitled"}</b>{row.track.artist ? " — " + row.track.artist : ""}
                    {:else if row.kind === "join"}joined the library
                    {:else if row.kind === "name"}is now known as <b>{row.detail || "…"}</b>
                    {:else}{row.kind === "playlist_new" ? "made" : row.kind === "playlist_delete" ? "deleted" : "edited"} <b>{row.title || "a playlist"}</b>
                    {/if}
                  </li>
                {/each}
              </ul>
              {#if group.rows.length > 5 && !revealed[groupKey]}
                <button type="button" class="actmore" onclick={() => revealed[groupKey] = true}>Show {group.rows.length - 5} more</button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
{:else}
  <p class="hint">{query ? "No matching activity." : "No recent listening activity."}</p>
{/each}
{/if}

<style>
  .actexpand { display: flex; align-items: center; gap: 10px; flex: 1 1 0; min-width: 0; min-height: 28px; padding: 0; background: transparent; border: 0; text-align: left; font: inherit; }
  span.actwho { cursor: inherit; }
  @media(max-width:760px) {
    .acttop { display: block; position: relative; padding: 0; }
    .acttop .actwho {
      position: absolute; top: 11px; left: 12px; z-index: 1;
      max-width: calc(100% - 125px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .actexpand {
      display: grid; grid-template-columns: minmax(0, 1fr) auto auto;
      gap: 4px 8px; padding: 11px 12px; width: 100%;
    }
    .actexpand .actsum { grid-column: 1 / -1; grid-row: 2; }
    .actexpand .actwhen { grid-column: 2; grid-row: 1; }
    .actexpand .actchev { grid-column: 3; grid-row: 1; }
  }
</style>
