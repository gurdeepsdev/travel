# Social and expense notifications

Implementation only: no push, merge, migration, provider configuration or deployment.
All examples use the existing notification inbox and push workers. Existing EXPLORE
and EXPENSES preferences, active-device/session checks and either-direction blocks
apply. Names use the privacy-filtered display name, username, then Someone fallback.
No comment text, tag caption, expense title, amount or balance reaches lock-screen copy.

## Research and explicit app policy

Instagram documents one Activity alert for the latest like and one push for the
initial like in a like/unlike/re-like sequence:
https://srt.facebook.com/help/instagram/500150933343536/
X documents likes on reposts, reposts and mentions as notification events:
https://help.x.com/en/managing-your-account/updating-email-preferences
Splitwise documents preference-based notifications for expense changes, excludes
self-actions, and delays some email notifications to avoid transient changes:
https://kb.splitwise.com/account-issues/why-am-i-not-receiving-email-notifications

These are documented behaviors, not evidence of those platforms' internal queues.
This app adopts a simpler explicit history policy: one event per actor + target +
action. Repeated PUT, reaction changes, unlike/re-like, Been There remove/readd and
repost retries do not create a second inbox item or another push job. The original
history item's read state is preserved; unlike does not remove it from history.
This last behavior intentionally differs from Instagram's current Activity UI.
Existing row-ID event keys are recognized semantically to avoid a deployment-time
duplicate after re-like. Old duplicate history is not purged. New queued delivery
is suppressed when its underlying action is no longer present. Re-adding after
that suppression does not resurrect the cancelled push. Already sent OS pushes
cannot be recalled; FCM retries after an uncertain network result can still duplicate
delivery, so frontend should upsert/deduplicate by notificationId.

## Social recipients and navigation

| Action/type | Recipient | Target |
|---|---|---|
| POST_REACTION_RECEIVED | Owner of the actual liked post | POST: liked post ID |
| POST_REPOST_RECEIVED | Original post owner | POST: original post ID |
| POST_BEEN_THERE_RECEIVED | Post owner | POST: post ID |
| COMMENT_LIKE_RECEIVED | Comment author, not automatically the post owner | COMMENT: comment ID |
| POST_TAG_RECEIVED | Each newly tagged user permitted to view the post | POST: post ID |

For a like on a repost, frontend must call the existing reaction API with the
repost's own post.id, not repost.originalPost.id. It notifies the reposter; it
does not also notify the original author. This was already the mutation model;
the regression test now covers inbox routing and the actual repost target.
Comments map to POST navigation with postId/commentId (and parentCommentId for
replies); all social POST links use https://artictern.com/post/{postId}.
Tag notifications are produced from inserted post_tagged_users relationships,
not guessed from free-form caption text. Existing tag eligibility is unchanged.

Mutation, notification and outbox writes share one DB transaction. New action
notifications skip self, either-direction blocks, inactive recipients, deleted
recipient profiles and missing/deleted source posts. Repost content edits do not
notify again. Remove/delete actions do not create social alerts. Notification
persistence failure rolls back the mutation, rather than silently losing alerts.
No existing request/response shape or count calculation is changed.

## Expenses and settlements

* Add: SHARED_EXPENSE_ADDED to active payer/split users other than the actor.
* Metadata/split edit: EXPENSE_SHARE_EDITED to the union of affected old/new users.
  No-op edits do not notify. Actual later edits remain separate events.
* Delete: SHARED_EXPENSE_DELETED to affected active users; repeated delete is silent.
* Settlement create: EXPENSE_SETTLEMENT_CREATED to the other party.
* Confirm/reject/cancel: EXPENSE_SETTLEMENT_CONFIRMED/REJECTED/CANCELLED to the other
  party after an authorized successful transition. A repeated transition is silent.
* Manual payment reminder: MANUAL_SETTLE_UP_REMINDER to the selected owing member.
  Existing creditor/debtor validation, 24-hour Redis cooldown, payload and websocket
  event remain. Notification transaction failure releases cooldown for retry.

Financial notifications link to EXPENSE_DASHBOARD with itineraryId and
https://artictern.com/itinerary/{itineraryId}/expenses; settlement events also
include settlementId when available. See [expense navigation](EXPENSE_NAVIGATION.md).
The client refetches using the existing authorized expense APIs.
No receipt/amount/title/balance is embedded. Removed participants and deleted
itineraries cannot receive delayed financial push. Existing history remains generic
and every follow-up API must still authorize access. Existing balances, precision,
settlement capacity, permissions and financial mutations are unchanged.
No new automated overdue scheduler or payment integration is introduced.

## Verification

The notification integration suite uses temporary local PostgreSQL and mocked
external sends to test the real repositories, transaction rollback, per-user inbox,
push enqueue/dispatch, concurrency, legacy keys, source removal, preferences, blocks,
expense split audiences, reminder failure, settlement transitions and balances.
Actual FCM/device rendering and deep-link tap handling require a separately
authorized UAT/device test after deployment; automated tests do not prove delivery.
