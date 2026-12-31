import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../supabaseClient';
import { signPhotoUrl, signPhotoUrls } from '../lib/photoUrls';
import { resizeImage } from '../utils/imageResize';

// PHOTO SLOTS: exactly two — 1) Facial photo (cards/discover),
// 2) Full-body photo (opened match screen). No extra slots.
const SLOTS = [
  { key: 'facial', label: 'Facial photo', hint: 'Face photo — used on cards', type: 'facial' },
  { key: 'full_body', label: 'Full-body photo', hint: 'Shown when someone opens your match', type: 'full_body' },
];

// M1: read the file's leading bytes to confirm the declared type.
async function sniffMagic(file, bytes, offset = 0) {
  const head = new Uint8Array(await file.slice(offset, offset + bytes.length).arrayBuffer());
  return bytes.every((b, i) => head[i] === b);
}

export default function Photos() {
  const navigate = useNavigate();
  const [photos, setPhotos] = useState({}); // { facial: url, full_body: url }
  const [photoDisplay, setPhotoDisplay] = useState({}); // temporary links used to show the photos
  const [uploadingSlot, setUploadingSlot] = useState(null);
  // Per-slot upload state machine: null | 'uploading' | 'done' | 'failed'.
  // Feedback happens ON the photo tile itself (spec §20) — never a
  // separate global spinner.
  const [slotStates, setSlotStates] = useState({});
  const [error, setError] = useState(null);
  const [userId, setUserId] = useState(null);

  useEffect(() => {
    fetchExistingPhotos();
  }, []);

  async function fetchExistingPhotos() {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      navigate('/login');
      return;
    }
    setUserId(user.id);

    const { data, error } = await supabase
      .from('photos')
      .select('photo_type, photo_url')
      .eq('user_id', user.id);

    if (!error && data) {
      const photoMap = {};
      data.forEach(item => { photoMap[item.photo_type] = item.photo_url; });
      setPhotos(photoMap);
      const signed = await signPhotoUrls(Object.values(photoMap));
      const display = {};
      for (const [type, url] of Object.entries(photoMap)) display[type] = signed.get(url) ?? null;
      setPhotoDisplay(display);
    }
  }

  const handlePhotoUpload = async (e, slot) => {
    const file = e.target.files[0];
    if (!file) return;

    // M1: real byte sniffing — client-reported MIME types are spoofable
    const isJpeg = file.type === 'image/jpeg' && await sniffMagic(file, [0xFF, 0xD8, 0xFF]);
    const isPng  = file.type === 'image/png'  && await sniffMagic(file, [0x89, 0x50, 0x4E, 0x47]);
    const isWebp = file.type === 'image/webp' && await sniffMagic(file, [0x57, 0x45, 0x42, 0x50], 8);
    if (!isJpeg && !isPng && !isWebp) {
      setError('Only JPG, PNG, or WebP images are allowed.');
      return;
    }

    // M1: hard size cap (5 MB) — protects storage + bandwidth
    if (file.size > 5 * 1024 * 1024) {
      setError('Image is too large. Maximum size is 5 MB.');
      return;
    }

    setUploadingSlot(slot.key);
    setSlotStates(prev => ({ ...prev, [slot.type]: 'uploading' }));
    setError(null);

    try {
      // PERF: resize + compress before upload (1200px longest edge).
      const resized = await resizeImage(file, 1200, 0.85);

      const storageFilePath = `${userId}/${slot.type}_${crypto.randomUUID()}.jpg`;

      const { error: uploadError } = await supabase.storage
        .from('user-photos')
        .upload(storageFilePath, resized, { cacheControl: '3600', upsert: true, contentType: 'image/jpeg' });
      if (uploadError) throw uploadError;

      const { data: { publicUrl } } = supabase.storage
        .from('user-photos')
        .getPublicUrl(storageFilePath);

      // Upsert the row for this slot (photos is keyed user_id+photo_type)
      const { error: dbError } = await supabase
        .from('photos')
        .upsert({
          user_id: userId,
          photo_type: slot.type,
          photo_url: publicUrl,
          display_order: slot.type === 'facial' ? 1 : 2,
        }, { onConflict: 'user_id,photo_type' });
      if (!dbError) {
        const verified = await supabase.functions.invoke('verify-photo', { body: { photo_type: slot.type } });
        if (verified.error || verified.data?.verified !== true) {
          const previousUrl = photos[slot.type];
          if (previousUrl) {
            await supabase.from('photos').upsert({
              user_id: userId,
              photo_type: slot.type,
              photo_url: previousUrl,
              display_order: slot.type === 'facial' ? 1 : 2,
            }, { onConflict: 'user_id,photo_type' });
          }
          setError('That file is not a JPEG, PNG, or WebP image.');
          setUploadingSlot(null);
          setSlotStates(prev => ({ ...prev, [slot.type]: 'failed' }));
          return;
        }
      }
      if (dbError) {
        // The row was not saved, so the file just uploaded is unused; the old photo stays untouched.
        try {
          await supabase.storage.from('user-photos').remove([storageFilePath]);
        } catch {
          // Cleanup of the unused new file is best-effort.
        }
        throw dbError;
      }

      // Delete the old file only after the new one is saved, so a failure never loses the photo.
      const previousUrl = photos[slot.type];
      if (previousUrl) {
        try {
          const previousPath = previousUrl.split('/user-photos/')[1];
          if (previousPath) {
            await supabase.storage.from('user-photos').remove([previousPath.split('?')[0]]);
          }
        } catch {
          // Old-photo cleanup is best-effort.
        }
      }

      setPhotos(prev => ({ ...prev, [slot.type]: publicUrl }));
      const signedNew = await signPhotoUrl(publicUrl);
      setPhotoDisplay(prev => ({ ...prev, [slot.type]: signedNew }));
      setSlotStates(prev => ({ ...prev, [slot.type]: 'done' }));
      setTimeout(() => setSlotStates(prev => ({ ...prev, [slot.type]: null })), 2500);
    } catch (err) {
      // FAILED: the old photo stays exactly where it was; the tile
      // itself reports the failure.
      console.error('Photo upload failed', err);
      setError('Upload failed. Please try a different image.');
      setSlotStates(prev => ({ ...prev, [slot.type]: 'failed' }));
    } finally {
      setUploadingSlot(null);
    }
  };

  return (
    <div style={styles.container}>
      <div style={styles.layoutBox}>
        <div style={styles.header}>
          <h1 style={styles.title}>Your Photos</h1>
          <p style={styles.subtitle}>Exactly two photos: a facial photo and a full-body photo.</p>
        </div>

        {error && <div style={styles.alertError}>{error}</div>}

        <div style={styles.slotList}>
          {SLOTS.map(slot => {
            const hasPhoto = !!photoDisplay[slot.type];
            const isUploading = uploadingSlot === slot.key;
            const slotState = slotStates[slot.type];
            return (
              <div key={slot.key} style={styles.slotCard}>
                <div style={styles.slotPreview}>
                  {hasPhoto ? (
                    <img src={photoDisplay[slot.type]} alt={slot.label} style={styles.previewImage} />
                  ) : (
                    <div style={styles.emptyPlaceholder}>
                      <span style={styles.slotIndicator}>{slot.hint}</span>
                    </div>
                  )}
                  {isUploading && (
                    <div style={styles.overlayLoader} role="status" aria-label="Uploading photo">
                      <span style={styles.uploadLabel}>Uploading…</span>
                    </div>
                  )}
                  {slotState === 'done' && (
                    <div style={styles.overlayDone} role="status">
                      <span style={styles.uploadLabel}>Uploaded ✓</span>
                    </div>
                  )}
                  {slotState === 'failed' && (
                    <div style={styles.overlayFailed} role="alert">
                      <span style={styles.uploadLabel}>Upload failed</span>
                    </div>
                  )}
                </div>
                <div style={styles.slotMeta}>
                  <span style={styles.slotTitle}>{slot.label}</span>
                  <label style={styles.uploadTriggerLabel}>
                    {hasPhoto ? 'Replace' : 'Add Photo'}
                    <input
                      type="file"
                      accept="image/*"
                      disabled={uploadingSlot !== null}
                      onChange={(e) => handlePhotoUpload(e, slot)}
                      style={styles.hiddenNativeInput}
                    />
                  </label>
                </div>
              </div>
            );
          })}
        </div>

        <button onClick={() => navigate('/profile')} style={styles.actionBtn}>
          Done
        </button>
      </div>
    </div>
  );
}

const styles = {
  container: {
    minHeight: '100vh',
    background: 'var(--bg)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '32px 16px',
    fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif'
  },
  layoutBox: {
    width: '100%',
    maxWidth: '520px',
    background: 'var(--surface)',
    border: '1px solid var(--border)',
    borderRadius: '16px',
    padding: '28px'
  },
  header: { marginBottom: '24px', textAlign: 'center' },
  title: { color: 'var(--text-primary)', fontSize: '22px', fontWeight: '800', margin: '0 0 6px 0' },
  subtitle: { color: 'var(--text-muted)', fontSize: '14px', margin: 0 },
  alertError: {
    background: 'var(--danger-soft)',
    border: '1px solid var(--danger)',
    color: 'var(--danger)',
    padding: '12px',
    borderRadius: '8px',
    fontSize: '13px',
    marginBottom: '20px',
    textAlign: 'center'
  },
  slotList: { display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '24px' },
  slotCard: {
    display: 'flex',
    gap: '14px',
    background: 'var(--surface-raised)',
    border: '1px solid var(--border)',
    borderRadius: '12px',
    padding: '12px'
  },
  slotPreview: {
    position: 'relative',
    width: '110px',
    height: '140px',
    borderRadius: '10px',
    overflow: 'hidden',
    flexShrink: 0
  },
  previewImage: { width: '100%', height: '100%', objectFit: 'cover' },
  emptyPlaceholder: {
    width: '100%', height: '100%',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    textAlign: 'center', padding: '8px'
  },
  slotIndicator: { color: 'var(--text-muted)', fontSize: '11px', fontWeight: '600' },
  overlayLoader: {
    position: 'absolute', inset: 0,
    background: 'rgba(0,0,0,0.75)',
    display: 'flex', alignItems: 'center', justifyContent: 'center'
  },
  overlayDone: {
    position: 'absolute', inset: 0,
    background: 'rgba(14, 107, 81, 0.72)',
    display: 'flex', alignItems: 'center', justifyContent: 'center'
  },
  overlayFailed: {
    position: 'absolute', inset: 0,
    background: 'rgba(229, 72, 77, 0.72)',
    display: 'flex', alignItems: 'center', justifyContent: 'center'
  },
  uploadLabel: {
    color: 'var(--text-on-accent)',
    fontSize: '12px',
    fontWeight: '700'
  },
  spinnerIcon: { fontSize: '20px' },
  slotMeta: {
    flex: 1, display: 'flex', flexDirection: 'column',
    justifyContent: 'center', gap: '10px'
  },
  slotTitle: { color: 'var(--text-primary)', fontSize: '15px', fontWeight: '700' },
  uploadTriggerLabel: {
    background: 'var(--accent)',
    color: 'var(--text-on-accent)',
    padding: '8px 14px',
    borderRadius: '20px',
    fontSize: '12px',
    fontWeight: '600',
    cursor: 'pointer',
    textAlign: 'center',
    alignSelf: 'flex-start'
  },
  hiddenNativeInput: { display: 'none' },
  actionBtn: {
    width: '100%',
    background: 'var(--accent)',
    color: 'var(--text-on-accent)',
    border: 'none',
    borderRadius: '10px',
    padding: '14px',
    fontSize: '15px',
    fontWeight: '700',
    cursor: 'pointer'
  }
};
