import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { resizeImage } from '../utils/imageResize'
import './PhotoUpload.css'

export default function PhotoUpload() {
  const navigate = useNavigate()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [photos, setPhotos] = useState({
    facial: null,
    full_body: null
  })
  const [previews, setPreviews] = useState({
    facial: null,
    full_body: null
  })

  // Exactly two photo slots per the product spec:
  // Photo 1 = facial photo, Photo 2 = full-body photo.
  const slots = [
    { key: 'facial', label: 'Photo 1 — Facial photo', type: 'facial', order: 1 },
    { key: 'full_body', label: 'Photo 2 — Full-body photo', type: 'full_body', order: 2 },
  ]

  // PERF: shared resize helper — caps longest edge at 1200px and
  // compresses to JPEG q0.85 (previously re-encoded at original
  // dimensions, so 12MP uploads stored at full size).
  async function convertToJpeg(file) {
    return resizeImage(file, 1200, 0.85)
  }

  async function sniffMagic(file, bytes, offset = 0) {
    const head = new Uint8Array(await file.slice(offset, offset + bytes.length).arrayBuffer())
    return bytes.every((b, i) => head[i] === b)
  }

  async function validatePhoto(file) {
    const isJpeg = file.type === 'image/jpeg' && await sniffMagic(file, [0xFF, 0xD8, 0xFF])
    const isPng = file.type === 'image/png' && await sniffMagic(file, [0x89, 0x50, 0x4E, 0x47])
    const isWebp = file.type === 'image/webp' && await sniffMagic(file, [0x57, 0x45, 0x42, 0x50], 8)
    if (!isJpeg && !isPng && !isWebp) {
      return 'Only JPG, PNG, or WebP images are allowed.'
    }
    if (file.size > 5 * 1024 * 1024) {
      return 'Image is too large. Maximum size is 5 MB.'
    }
    return ''
  }

  async function handleFileSelect(e, key) {
    const file = e.target.files[0]
    if (!file) return
    const problem = await validatePhoto(file)
    if (problem) {
      setError(problem)
      e.target.value = ''
      return
    }
    setError('')
    setPhotos(prev => ({ ...prev, [key]: file }))
    setPreviews(prev => ({ ...prev, [key]: URL.createObjectURL(file) }))
  }

  function removePhoto(key) {
    setPhotos(prev => ({ ...prev, [key]: null }))
    setPreviews(prev => ({ ...prev, [key]: null }))
  }

  const allUploaded = Object.values(photos).every(p => p !== null)

  async function handleSubmit() {
    if (!allUploaded) {
      setError('Please upload both photos — a facial photo and a full-body photo.')
      return
    }

    setLoading(true)
    setError('')

    // Route is wrapped in AuthGuard; session is guaranteed here.
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) return
    const userId = session.user.id

    for (const slot of slots) {
      const originalFile = photos[slot.key]
      const problem = await validatePhoto(originalFile)
      if (problem) {
        setError(problem)
        setLoading(false)
        return
      }
      const file = await convertToJpeg(originalFile)
      const path = `${userId}/${slot.type}_${crypto.randomUUID()}.jpg`

      const { error: uploadError } = await supabase.storage
        .from('user-photos')
        .upload(path, file, { upsert: true, contentType: 'image/jpeg' })

      if (uploadError) {
        console.error('Upload error:', uploadError)
        setError('Upload failed. Please try a different image.')
        setLoading(false)
        return
      }

      const { data: urlData } = supabase.storage
        .from('user-photos')
        .getPublicUrl(path)

      await supabase.from('photos').upsert({
        user_id: userId,
        photo_url: urlData.publicUrl,
        photo_type: slot.type,
        display_order: slot.order
      }, { onConflict: 'user_id,photo_type' })
      const verified = await supabase.functions.invoke('verify-photo', { body: { photo_type: slot.type } })
      if (verified.error || verified.data?.verified !== true) {
        setError('That file is not a JPEG, PNG, or WebP image.')
        setLoading(false)
        return
      }
    }

    setLoading(false)
    navigate('/home')
  }

  return (
    <div className="photo-container">
      <div className="photo-card">
        <h2 className="photo-title">Upload Your Photos</h2>
        <p className="photo-subtitle">
          Both photos are required: a facial photo and a full-body photo.
        </p>

        <div className="photo-grid">
          {slots.map(slot => (
            <div key={slot.key} className="photo-slot">
              <p className="slot-label">{slot.label}</p>
              {previews[slot.key] ? (
                <div className="photo-preview-wrapper">
                  <img
                    src={previews[slot.key]}
                    alt={slot.label}
                    className="photo-preview"
                  />
                  <button
                    className="remove-btn"
                    onClick={() => removePhoto(slot.key)}
                  >
                    ✕
                  </button>
                </div>
              ) : (
                <label className="upload-label">
                  <span className="upload-icon">📷</span>
                  <span className="upload-text">Tap to upload</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="file-input"
                    onChange={e => handleFileSelect(e, slot.key)}
                  />
                </label>
              )}
            </div>
          ))}
        </div>

        {error && <p className="photo-error">{error}</p>}

        <button
          className="photo-btn"
          onClick={handleSubmit}
          disabled={!allUploaded || loading}
        >
          {loading ? 'Uploading...' : 'Continue'}
        </button>

        <p className="photo-count">
          {Object.values(photos).filter(Boolean).length} of 2 photos uploaded
        </p>
      </div>
    </div>
  )
}