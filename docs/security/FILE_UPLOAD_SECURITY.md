# File upload security

Uploads go to private bucket `user-photos` under `{auth.uid()}/…`. Reads use signed URLs (`src/lib/photoUrls.js`) after `can_view_user_photos`.

`Photos.jsx` and `PhotoUpload.jsx` check magic bytes and 5 MB on the client, then re-encode JPEG.

Smallest server close: set the bucket file-size limit to 5 MB and allow `image/jpeg` only. Client checks stay as UX. Malware scanning is not required for re-encoded profile JPEGs.
