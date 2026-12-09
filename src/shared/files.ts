import { arrayBufferToBase64 } from './base64'
import { mimeFromFileName } from './mime'
import { newId } from './defaults'

export interface StoredFile {
  id: string
  name: string
  mime: string
  size: number
  blob: Blob
  createdAt: number
}

const DB_NAME = 'mockup-request'
const DB_VERSION = 1
const STORE = 'files'

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return dbPromise
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export async function putFile(file: StoredFile): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  tx.objectStore(STORE).put(file)
  await txDone(tx)
}

export async function getFile(id: string): Promise<StoredFile | null> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const request = tx.objectStore(STORE).get(id)
    request.onsuccess = () => resolve((request.result as StoredFile | undefined) ?? null)
    request.onerror = () => reject(request.error)
  })
}

export async function deleteFile(id: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  tx.objectStore(STORE).delete(id)
  await txDone(tx)
}

export async function listFiles(): Promise<StoredFile[]> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const request = tx.objectStore(STORE).getAll()
    request.onsuccess = () => resolve((request.result as StoredFile[]) ?? [])
    request.onerror = () => reject(request.error)
  })
}

export async function saveFileBlob(blob: Blob, name: string): Promise<StoredFile> {
  const file: StoredFile = {
    id: newId('file-'),
    name,
    mime: blob.type || mimeFromFileName(name),
    size: blob.size,
    blob,
    createdAt: Date.now()
  }
  await putFile(file)
  return file
}

export async function getFileBase64(id: string): Promise<{ name: string; mime: string; base64: string } | null> {
  const file = await getFile(id)
  if (!file) return null
  const buffer = await file.blob.arrayBuffer()
  return { name: file.name, mime: file.mime, base64: arrayBufferToBase64(buffer) }
}
