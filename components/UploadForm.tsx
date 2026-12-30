'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '')

interface LinkInfo {
  title: string
  accept: string[]
  maxImageBytes: number
  maxVideoBytes: number
}

interface Item {
  id: number
  file: File
  state: 'waiting' | 'uploading' | 'done' | 'error'
  progress: number
  message?: string
  /** Trying again cannot help, e.g. the file is too big. */
  final?: boolean
}

/** Some Android file managers hand over a file with no type at all. */
const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
}

function typeOf(file: File): string {
  return file.type || TYPE_BY_EXTENSION[file.name.split('.').pop()?.toLowerCase() ?? ''] || ''
}

/** An API failure whose message is written for the person reading it. */
class RequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/api/upload/${path}`, {
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    })
  } catch {
    throw new RequestError(0, 'We could not reach the server. Check your connection.')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new RequestError(
      res.status,
      typeof data?.error === 'string' && res.status < 500
        ? data.error
        : 'Something went wrong. Please try again.',
    )
  }
  return data as T
}

/** XMLHttpRequest because fetch cannot report how much has been sent. */
function put(url: string, file: File, type: string, onProgress: (fraction: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const failed = () => reject(new RequestError(0, 'The upload was interrupted. Please try again.'))
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    xhr.setRequestHeader('Content-Type', type)
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : failed())
    xhr.onerror = failed
    xhr.onabort = failed
    xhr.send(file)
  })
}

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024)

export default function UploadForm({ token }: { token: string }) {
  const [info, setInfo] = useState<LinkInfo | null>(null)
  const [loadError, setLoadError] = useState<RequestError | null>(null)
  const [name, setName] = useState('')
  const [items, setItems] = useState<Item[]>([])
  const [busy, setBusy] = useState(false)
  const nextId = useRef(0)
  const path = encodeURIComponent(token)

  const load = useCallback(() => {
    setLoadError(null)
    request<LinkInfo>(path).then(setInfo, setLoadError)
  }, [path])

  useEffect(load, [load])

  // Closing the tab mid-upload loses the file, so ask first.
  useEffect(() => {
    if (!busy) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [busy])

  if (loadError) {
    const gone = loadError.status === 404 || loadError.status === 410
    return (
      <div className="rounded-lg bg-white p-8 text-center shadow-lg">
        <h1 className="mb-3 text-2xl font-bold text-primary">
          {gone ? 'This link is not available' : 'We could not open this page'}
        </h1>
        <p className="text-gray-600">
          {loadError.message}
          {gone && ' Please ask the person who sent it for a new one.'}
        </p>
        {!gone && (
          <button onClick={load} className="mt-6 rounded-lg bg-primary px-6 py-3 text-white">
            Try again
          </button>
        )}
      </div>
    )
  }

  if (!info) {
    return (
      <p className="py-20 text-center text-gray-600" role="status">
        Opening the upload page. This can take up to a minute.
      </p>
    )
  }

  const update = (id: number, change: Partial<Item>) =>
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...change } : i)))

  function add(files: FileList) {
    const added = Array.from(files).map((file): Item => {
      const type = typeOf(file)
      const max = type.startsWith('video/') ? info!.maxVideoBytes : info!.maxImageBytes
      const message = !info!.accept.includes(type)
        ? 'This file type is not supported.'
        : file.size > max
          ? `This file is over the ${mb(max)} MB limit.`
          : file.size === 0
            ? 'This file is empty.'
            : undefined
      return {
        id: nextId.current++,
        file,
        state: message ? 'error' : 'waiting',
        progress: 0,
        message,
        final: !!message,
      }
    })
    setItems((prev) => [...prev, ...added])
  }

  async function send() {
    setBusy(true)
    // One at a time: on mobile data, parallel uploads mostly slow each other.
    for (const item of items) {
      if (item.state === 'done' || item.final) continue
      update(item.id, { state: 'uploading', progress: 0, message: undefined })
      try {
        const type = typeOf(item.file)
        const { uploadUrl, ticket } = await request<{ uploadUrl: string; ticket: string }>(
          `${path}/presign`,
          { mimeType: type, size: item.file.size },
        )
        await put(uploadUrl, item.file, type, (progress) => update(item.id, { progress }))
        await request(`${path}/confirm`, { ticket, name: name.trim() || undefined })
        update(item.id, { state: 'done', progress: 1 })
      } catch (e) {
        update(item.id, {
          state: 'error',
          message: e instanceof RequestError ? e.message : 'Upload failed. Please try again.',
        })
      }
    }
    setBusy(false)
  }

  const pending = items.filter((i) => i.state !== 'done' && !i.final).length
  const done = items.filter((i) => i.state === 'done').length

  return (
    <div className="rounded-lg bg-white p-6 shadow-lg md:p-8">
      <h1 className="text-3xl font-bold text-primary">{info.title}</h1>
      <p className="mt-2 text-gray-600">
        Share your photos and videos with PlayChange Foundation. They are sent in full quality.
      </p>

      <label htmlFor="uploader-name" className="mb-2 mt-6 block font-medium text-gray-700">
        Your name <span className="font-normal text-gray-500">(optional)</span>
      </label>
      <input
        id="uploader-name"
        value={name}
        maxLength={80}
        autoComplete="name"
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        className="w-full rounded-lg border border-gray-300 px-4 py-3 focus:border-primary focus:ring-2 focus:ring-primary/20"
      />

      <label
        className={`mt-6 block rounded-lg border-2 border-dashed border-gray-300 p-8 text-center focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 ${
          busy ? 'opacity-50' : 'cursor-pointer hover:border-primary'
        }`}
      >
        <span className="font-medium text-primary">Choose photos or videos</span>
        <span className="mt-1 block text-sm text-gray-500">
          Photos up to {mb(info.maxImageBytes)} MB, videos up to {mb(info.maxVideoBytes)} MB
        </span>
        <input
          type="file"
          multiple
          accept={info.accept.join(',')}
          disabled={busy}
          className="sr-only"
          onChange={(e) => {
            if (e.target.files) add(e.target.files)
            // So that picking the same file again still counts as a change.
            e.target.value = ''
          }}
        />
      </label>

      {items.length > 0 && (
        <ul className="mt-6 space-y-3">
          {items.map((item) => (
            <li key={item.id} className="text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate text-gray-700">{item.file.name}</span>
                {item.state === 'done' ? (
                  <span className="shrink-0 text-green-700">Sent</span>
                ) : item.state === 'uploading' ? (
                  <span className="shrink-0 text-gray-500">{Math.round(item.progress * 100)}%</span>
                ) : (
                  <button
                    onClick={() => setItems((prev) => prev.filter((i) => i.id !== item.id))}
                    disabled={busy}
                    aria-label={`Remove ${item.file.name}`}
                    className="shrink-0 text-gray-500 hover:text-red-600 disabled:opacity-50"
                  >
                    Remove
                  </button>
                )}
              </div>
              {item.state === 'uploading' && (
                <div className="mt-1 h-1.5 overflow-hidden rounded bg-gray-200">
                  <div className="h-full bg-primary" style={{ width: `${item.progress * 100}%` }} />
                </div>
              )}
              {item.message && <p className="mt-1 text-red-700">{item.message}</p>}
            </li>
          ))}
        </ul>
      )}

      <div aria-live="polite">
        {!busy && done > 0 && (
          <p className="mt-6 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-green-800">
            Thank you! {done} file{done === 1 ? '' : 's'} sent.
          </p>
        )}
      </div>

      {(pending > 0 || busy) && (
        <button
          onClick={send}
          disabled={busy}
          className="mt-6 w-full rounded-lg bg-primary px-6 py-3 font-medium text-white hover:bg-primary/90 disabled:opacity-50"
        >
          {busy ? 'Uploading, keep this page open' : `Send ${pending} file${pending === 1 ? '' : 's'}`}
        </button>
      )}

      <p className="mt-6 text-xs text-gray-500">
        By sending files you confirm that you may share them, and that PlayChange Foundation may
        use them on its website and in its communications.
      </p>
    </div>
  )
}
