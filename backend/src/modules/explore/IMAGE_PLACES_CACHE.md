# City place image-catalog cache

Applies only to `GET /api/v1/explore/cities/{cityId}/places`. The response envelope, places, image URLs, filtering, ordering and pagination contract are unchanged. No Nginx, image processing, other Explore endpoint or deployment changes are included.

- Validated upstream `/place-images` catalog pages are cached in Redis for **90 seconds**; the final API response is not cached.
- Every request still checks that the local city is active and re-runs current local POI eligibility/provider matching. Closed/deleted/unmatched local places are not resurrected by a cached catalog.
- Keys use a versioned namespace and SHA-256 digest of city ID/name/country, page limit, cursor and integration URL/key. Matching Redis hash tags keep cache/lease keys in one Redis Cluster slot. Raw cursors and credentials are not stored in keys or logs. Changing the integration configuration isolates old cache entries.
- Same-key requests within a Node process share one in-flight catalog fetch. A maximum of 256 distinct in-flight keys is retained; extra keys fall back to the original upstream request.
- Across processes, an 8-second Redis NX lease coordinates cache population. Followers poll for at most 1.2 seconds, then fetch normally rather than waiting indefinitely. Only the lease owner can atomically publish the catalog and release its lock. Expired/replaced owners cannot overwrite another owner's result or remove their lock.
- Redis uses a dedicated duplicate of the existing configured connection, with offline queueing disabled, no per-request retries and a 150 ms command timeout. Shared Redis clients/settings remain unchanged. Disconnected/erroring cache connections fail open to the normal catalog fetch. The existing upstream timeout remains 5 seconds.
- Only successful, structurally valid catalog pages of at most 1 MiB are cached. Legitimately empty successful pages may be cached; unknown cities, upstream outages, malformed data, invalid-cursor errors and database failures are not cached as empty API responses. Corrupt Redis values are treated as misses.
- Catalog publication changes can take up to 90 seconds to appear on a cached page. Existing images are not modified, downloaded or compressed by this cache. Published images retain their existing CDN cache behavior. A cache hit avoids the catalog network call, not the local SQL checks.

No migration or new environment variable is required. Existing Redis configuration is reused. Tests mock Redis/HTTP and verify expiry, concurrent fetches, cross-instance coordination, lease ownership, key isolation, failure recovery and unchanged response behavior; they do not send load to UAT.
