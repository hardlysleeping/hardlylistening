<script lang="ts">
  import type { Library } from "../lib/library/store.svelte";
  import type {
    ShareComment,
    SocialDiscussionKind,
    SocialDiscussionSummary,
    SocialMember,
  } from "../lib/hardly/social";
  import { socialPreferences } from "../lib/app/socialPrefs.svelte";

  interface Props {
    library: Library;
    kind: SocialDiscussionKind;
    target: string;
    title?: string;
    open?: boolean;
    /** Render inside a host panel instead of as a modal sheet. */
    inline?: boolean;
    onclose?: () => void;
    onmember?: (member: SocialMember) => void;
  }

  let {
    library,
    kind,
    target,
    title,
    open = true,
    inline = false,
    onclose,
    onmember,
  }: Props = $props();

  const supported = $derived(
    socialPreferences.enabled && library.socialSupport() === "available",
  );

  let summary = $state<SocialDiscussionSummary | null>(null);
  let items = $state<ShareComment[]>([]);
  let nextAfter = $state<number | null>(null);
  let loading = $state(false);
  let error = $state("");
  let draft = $state("");
  let edits = $state<Record<number, string>>({});
  let confirmDelete = $state<Record<number, boolean>>({});
  let voteBusy = $state(false);
  let commentBusy = $state(false);
  let likeBusy = $state<Record<number, boolean>>({});
  let editBusy = $state<Record<number, boolean>>({});

  let epoch = 0;
  let loadedKey = "";

  function without<T>(record: Record<number, T>, id: number): Record<number, T> {
    const next = { ...record };
    delete next[id];
    return next;
  }

  function errorText(failure: unknown, fallback: string): string {
    return failure instanceof Error ? failure.message : fallback;
  }

  function reset(): void {
    epoch++;
    summary = null;
    items = [];
    nextAfter = null;
    loading = false;
    error = "";
    draft = "";
    edits = {};
    confirmDelete = {};
    voteBusy = false;
    commentBusy = false;
    likeBusy = {};
    editBusy = {};
  }

  $effect(() => {
    const key = kind + "|" + target;
    if (!open || !supported) {
      loadedKey = "";
      return;
    }
    if (loadedKey === key) return;
    loadedKey = key;
    reset();
    void loadPage(0, false);
  });

  async function loadPage(after: number, append: boolean): Promise<void> {
    const token = ++epoch;
    const existing = append ? items : [];
    loading = true;
    error = "";
    try {
      const page = await library.discussion(kind, target, after);
      if (token !== epoch) return;
      if (!page) throw new Error("Votes and comments are not available on this server.");
      summary = page.summary;
      items = append ? [...existing, ...page.items] : page.items;
      nextAfter = page.nextAfter;
    } catch (failure) {
      if (token !== epoch) return;
      error = errorText(failure, "Comments could not be loaded.");
    } finally {
      if (token === epoch) loading = false;
    }
  }

  async function vote(value: -1 | 0 | 1): Promise<void> {
    if (voteBusy) return;
    const token = epoch;
    voteBusy = true;
    error = "";
    try {
      const answer = await library.voteDiscussion(kind, target, value);
      if (token !== epoch) return;
      if (!answer) throw new Error("Votes and comments are not available on this server.");
      summary = answer.summary;
    } catch (failure) {
      if (token !== epoch) return;
      error = errorText(failure, "Could not save that vote.");
    } finally {
      if (token === epoch) voteBusy = false;
    }
  }

  async function submitComment(): Promise<void> {
    const body = draft.trim();
    if (!body || commentBusy) return;
    const token = epoch;
    commentBusy = true;
    error = "";
    try {
      const answer = await library.commentDiscussion(kind, target, body);
      if (token !== epoch) return;
      if (!answer) throw new Error("Votes and comments are not available on this server.");
      draft = "";
      await loadPage(0, false);
    } catch (failure) {
      if (token !== epoch) return;
      error = errorText(failure, "The comment could not be saved.");
    } finally {
      if (token === epoch) commentBusy = false;
    }
  }

  async function likeComment(commentId: number): Promise<void> {
    if (likeBusy[commentId]) return;
    const token = epoch;
    likeBusy = { ...likeBusy, [commentId]: true };
    error = "";
    try {
      const answer = await library.likeDiscussionComment(kind, target, commentId);
      if (token !== epoch) return;
      if (!answer) throw new Error("Votes and comments are not available on this server.");
      await loadPage(0, false);
    } catch (failure) {
      if (token !== epoch) return;
      error = errorText(failure, "The like could not be saved.");
    } finally {
      if (token === epoch) likeBusy = without(likeBusy, commentId);
    }
  }

  async function saveEdit(commentId: number): Promise<void> {
    const body = (edits[commentId] ?? "").trim();
    if (!body || editBusy[commentId]) return;
    const token = epoch;
    editBusy = { ...editBusy, [commentId]: true };
    error = "";
    try {
      const answer = await library.commentDiscussion(kind, target, body, commentId, false);
      if (token !== epoch) return;
      if (!answer) throw new Error("Votes and comments are not available on this server.");
      edits = without(edits, commentId);
      await loadPage(0, false);
    } catch (failure) {
      if (token !== epoch) return;
      error = errorText(failure, "The comment could not be saved.");
    } finally {
      if (token === epoch) editBusy = without(editBusy, commentId);
    }
  }

  async function removeComment(commentId: number): Promise<void> {
    if (editBusy[commentId]) return;
    const token = epoch;
    editBusy = { ...editBusy, [commentId]: true };
    error = "";
    try {
      const answer = await library.commentDiscussion(kind, target, "", commentId, true);
      if (token !== epoch) return;
      if (!answer) throw new Error("Votes and comments are not available on this server.");
      confirmDelete = without(confirmDelete, commentId);
      await loadPage(0, false);
    } catch (failure) {
      if (token !== epoch) return;
      error = errorText(failure, "The comment could not be deleted.");
    } finally {
      if (token === epoch) editBusy = without(editBusy, commentId);
    }
  }

  function memberLabel(member: SocialMember): string {
    return member.name || "Someone";
  }

  function symbol(icon: string): string {
    return ({ music: "♫", headphones: "🎧", star: "★", sun: "☀", moon: "☾" } as Record<string, string>)[icon] || "♫";
  }
</script>

{#if open && supported}
  {#if !inline}
    <div class="discussion-backdrop" role="presentation" onclick={onclose}></div>
  {/if}
  <section
    class="discussion"
    class:inline
    role={inline ? "region" : "dialog"}
    aria-modal={inline ? undefined : true}
    aria-label={title ? `Votes and comments for ${title}` : "Votes and comments"}
  >
    <header class="discussion-head">
      <div>
        <h2>{title || "Discussion"}</h2>
        {#if summary}
          <span class="discussion-meta">Score {summary.score} · {summary.comments} {summary.comments === 1 ? "comment" : "comments"}</span>
        {/if}
      </div>
      {#if !inline}
        <button type="button" class="discussion-close" aria-label="Close discussion" onclick={onclose}>✕</button>
      {/if}
    </header>

    {#if error}<p class="discussion-error" role="alert">{error}</p>{/if}

    {#if summary}
      <div class="discussion-votes" role="group" aria-label="Vote on this target">
        <button
          type="button"
          class="vote up"
          class:on={summary.vote === 1}
          aria-label="Vote up"
          aria-pressed={summary.vote === 1}
          disabled={voteBusy}
          onclick={() => void vote(1)}
        >▲ <span>{summary.up}</span></button>
        <b class="score">{summary.score}</b>
        <button
          type="button"
          class="vote down"
          class:on={summary.vote === -1}
          aria-label="Vote down"
          aria-pressed={summary.vote === -1}
          disabled={voteBusy}
          onclick={() => void vote(-1)}
        >▼ <span>{summary.down}</span></button>
        {#if summary.vote !== 0}
          <button type="button" class="vote-clear" disabled={voteBusy} onclick={() => void vote(0)}>Reset vote</button>
        {/if}
      </div>

      {#if summary.voters.length}
        <div class="voters" aria-label="Members who voted">
          <small>Voted:</small>
          {#each summary.voters as voter (voter.id + "|" + voter.value)}
            {#if onmember && voter.id}
              <button type="button" class="voter" title={`Open ${memberLabel(voter)}'s profile`} onclick={() => onmember({ id: voter.id, name: voter.name, icon: voter.icon })}>
                {symbol(voter.icon)} {memberLabel(voter)} {voter.value > 0 ? "▲" : "▼"}
              </button>
            {:else}
              <span class="voter">{symbol(voter.icon)} {memberLabel(voter)} {voter.value > 0 ? "▲" : "▼"}</span>
            {/if}
          {/each}
        </div>
      {/if}
    {/if}

    <p class="discussion-note">Shared with every approved member. Plain text only.</p>

    {#if loading && !items.length}
      <p class="discussion-status" role="status">Loading comments…</p>
    {/if}

    {#each items as comment (comment.id)}
      <article class="comment">
        <header class="comment-head">
          {#if onmember && comment.member.id}
            <button type="button" class="who" onclick={() => onmember(comment.member)}>{symbol(comment.member.icon)} {memberLabel(comment.member)}</button>
          {:else}
            <span class="who">{symbol(comment.member.icon)} {memberLabel(comment.member)}</span>
          {/if}
          <small>{comment.createdAt}</small>
        </header>
        {#if edits[comment.id] !== undefined}
          <textarea
            maxlength="2000"
            aria-label="Edit comment"
            value={edits[comment.id]}
            oninput={(event) => (edits = { ...edits, [comment.id]: event.currentTarget.value })}
          ></textarea>
          <div class="comment-actions">
            <button type="button" class="primary" disabled={!!editBusy[comment.id] || !(edits[comment.id] ?? "").trim()} onclick={() => void saveEdit(comment.id)}>Save</button>
            <button type="button" disabled={!!editBusy[comment.id]} onclick={() => (edits = without(edits, comment.id))}>Cancel</button>
          </div>
        {:else}
          <p class="comment-body">{comment.body}</p>
          <div class="comment-actions">
            <button
              type="button"
              class="comment-like"
              class:on={comment.liked}
              aria-pressed={comment.liked}
              aria-label={comment.liked ? "Unlike this comment" : "Like this comment"}
              disabled={!!likeBusy[comment.id]}
              onclick={() => void likeComment(comment.id)}
            >{comment.liked ? "♥" : "♡"}{comment.likes ? ` ${comment.likes}` : ""}</button>
            {#if comment.canEdit}
              <button type="button" disabled={!!editBusy[comment.id]} onclick={() => (edits = { ...edits, [comment.id]: comment.body })}>Edit</button>
              {#if confirmDelete[comment.id]}
                <button type="button" class="danger" disabled={!!editBusy[comment.id]} onclick={() => void removeComment(comment.id)}>Confirm delete</button>
                <button type="button" disabled={!!editBusy[comment.id]} onclick={() => (confirmDelete = without(confirmDelete, comment.id))}>Cancel</button>
              {:else}
                <button type="button" disabled={!!editBusy[comment.id]} onclick={() => (confirmDelete = { ...confirmDelete, [comment.id]: true })}>Delete</button>
              {/if}
            {/if}
          </div>
        {/if}
      </article>
    {/each}

    {#if !loading && !items.length && summary}
      <p class="discussion-status">No comments yet.</p>
    {/if}

    {#if nextAfter}
      <button type="button" class="more" disabled={loading} onclick={() => void loadPage(nextAfter ?? 0, true)}>
        {loading ? "Loading…" : "More comments"}
      </button>
    {/if}

    <div class="composer">
      <textarea
        maxlength="2000"
        aria-label="New comment"
        placeholder="Add a comment…"
        bind:value={draft}
      ></textarea>
      <button type="button" class="primary" disabled={commentBusy || !draft.trim()} onclick={() => void submitComment()}>Post comment</button>
    </div>
  </section>
{/if}

<style>
  .discussion-backdrop {
    position: fixed;
    inset: 0;
    background: #000a;
    z-index: 100;
  }

  .discussion {
    position: fixed;
    z-index: 101;
    left: 50%;
    transform: translateX(-50%);
    bottom: 0;
    width: min(600px, 100vw);
    max-height: min(88dvh, 760px);
    overflow: auto;
    overscroll-behavior: contain;
    background: var(--panel, #17171b);
    color: var(--text, #f2f2f4);
    border: 1px solid var(--line, #34343d);
    border-radius: 18px 18px 0 0;
    padding: 18px 16px calc(18px + var(--safe-b, 0px));
    display: grid;
    gap: 12px;
    box-shadow: 0 -14px 40px #0008;
  }

  .discussion.inline {
    position: static;
    transform: none;
    width: 100%;
    max-height: none;
    border-radius: 14px;
    box-shadow: none;
    padding: 14px;
  }

  .discussion-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .discussion-head h2 {
    margin: 0;
    font-size: 1.05rem;
    line-height: 1.25;
  }

  .discussion-meta {
    color: var(--dim, #9a9aa8);
    font-size: 0.78rem;
  }

  .discussion-close {
    border: 1px solid var(--line, #34343d);
    background: transparent;
    color: inherit;
    border-radius: 999px;
    width: 34px;
    height: 34px;
    flex: none;
  }

  .discussion-error {
    margin: 0;
    padding: 8px 10px;
    border: 1px solid #e0606055;
    border-radius: 10px;
    color: #ff8f8f;
    font-size: 0.85rem;
  }

  .discussion-votes {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }

  .vote, .vote-clear, .comment-actions button, .more, .primary, .voter {
    min-height: 34px;
    border-radius: 9px;
    border: 1px solid var(--line, #34343d);
    background: transparent;
    color: inherit;
    padding: 4px 10px;
    font: inherit;
  }

  .vote {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 56px;
    justify-content: center;
  }

  .vote.on, .comment-like.on {
    border-color: var(--accent, #e67845);
    color: var(--accent, #e67845);
  }

  .score {
    min-width: 26px;
    text-align: center;
    font-size: 1.05rem;
  }

  .voters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .voters small {
    color: var(--dim, #9a9aa8);
  }

  .voter {
    min-height: 28px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.78rem;
  }

  .discussion-note, .discussion-status, .comment-head small {
    margin: 0;
    color: var(--dim, #9a9aa8);
    font-size: 0.78rem;
  }

  .comment {
    display: grid;
    gap: 6px;
    padding-top: 10px;
    border-top: 1px solid var(--line, #34343d);
  }

  .comment-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
  }

  .who {
    border: 0;
    background: transparent;
    color: inherit;
    padding: 0;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    text-align: left;
  }

  button.who {
    text-decoration: underline;
    text-decoration-color: var(--line, #34343d);
    text-underline-offset: 2px;
  }

  .comment-body {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.45;
  }

  .comment-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .comment-actions button {
    min-height: 30px;
    padding: 2px 9px;
    font-size: 0.8rem;
  }

  .comment-like {
    border-color: transparent;
  }

  .comment-actions .danger {
    border-color: #e06060;
    color: #ff8f8f;
  }

  textarea {
    width: 100%;
    min-height: 74px;
    resize: vertical;
    border-radius: 10px;
    border: 1px solid var(--line, #34343d);
    background: var(--panel2, #1d1d23);
    color: inherit;
    padding: 8px 10px;
    font: inherit;
    font-size: 16px;
  }

  .composer {
    display: grid;
    gap: 8px;
  }

  .primary {
    border-color: var(--accent, #e67845);
    justify-self: start;
  }

  button:disabled {
    opacity: 0.55;
  }

  @media (min-width: 700px) {
    .discussion:not(.inline) {
      bottom: auto;
      top: 50%;
      transform: translate(-50%, -50%);
      border-radius: 18px;
    }
  }
</style>
