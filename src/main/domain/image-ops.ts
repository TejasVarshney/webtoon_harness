import fs from 'node:fs'
import type { CropArea } from '@shared/types'
import { ImageUnavailableError } from '../models/providers/types'
import type { ProjectContext } from '../storage/project-store'
import { isNotFound } from '../storage/fs-errors'
import { PathEscapeError } from './errors'
import { layoutGuideBitmap } from './layout-guide'

/** Long-edge limit for images sent to a text/vision model. */
export const MAX_TEXT_MODEL_IMAGE_EDGE = 1568
/** Long-edge limit for reference images sent to an image model. */
export const MAX_REFERENCE_IMAGE_EDGE = 1536
/** JPEG quality for images sent to a text/vision model. */
const TEXT_MODEL_JPEG_QUALITY = 85

interface DownscaleOptions {
  /** Encoding of a decoded image. Default `png`. Bytes that cannot be decoded are passed through as they are. */
  format?: 'png' | 'jpeg'
}

/** Image resizing, behind an interface so tests need no Electron. */
export interface ImageOps {
  /**
   * Shrinks the image when its long edge exceeds `maxEdge` and re-encodes it. An image the decoder cannot read
   * (WebP on Electron's `nativeImage`) comes back unchanged with its sniffed MIME; bytes that are no image at all
   * throw `UnreadableImageError`. Never resolves to empty data.
   */
  downscale(data: Buffer, maxEdge: number, opts?: DownscaleOptions): Promise<{ mime: string; data: Buffer }>
  size(data: Buffer): { width: number; height: number }
  /**
   * The part of the image `area` covers (fractions of its width and height), as a PNG. Throws `UnreadableImageError`
   * for what the decoder cannot read (WebP on Electron's `nativeImage`): a crop never passes the image through whole.
   */
  crop(data: Buffer, area: CropArea): Buffer
  /**
   * A layout sketch as a faint line guide for an image model (`layoutGuideBitmap`): its strokes only, faint grey on
   * white, without fills, washes, colour or a frame line, as a PNG of the same size. A sketch sent as drawn gets copied
   * into the picture as grey pencil. Throws `UnreadableImageError` for what the decoder cannot read.
   */
  layoutGuide(data: Buffer): Buffer
}

/** The bytes are not a png, jpeg, webp or gif image. */
export class UnreadableImageError extends Error {
  constructor(message = 'Not a readable image: use png, jpg, webp or gif') {
    super(message)
    this.name = 'UnreadableImageError'
  }
}

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** The format the magic bytes name, or null when they name none of png, jpeg, webp and gif. */
export function sniffImageMime(data: Buffer): ImageMime | null {
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  const gif = data.subarray(0, 6).toString('ascii')
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif'
  return null
}

/** The part of Electron's `NativeImage` the image ops use. */
export interface NativeImageLike {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  resize(options: { width: number; height: number; quality: 'best' }): NativeImageLike
  toPNG(): Buffer
  toJPEG(quality: number): Buffer
  crop(rect: { x: number; y: number; width: number; height: number }): NativeImageLike
  toBitmap(): Buffer
}

export interface NativeImageFactory {
  createFromBuffer(data: Buffer): NativeImageLike
  createFromBitmap(data: Buffer, options: { width: number; height: number }): NativeImageLike
}

/**
 * `ImageOps` on a `nativeImage`-like decoder (Electron's in production). What the decoder cannot read
 * is passed through with the MIME its magic bytes name, so a WebP never reaches a model as empty data.
 */
export function createNativeImageOps(native: NativeImageFactory): ImageOps {
  return {
    async downscale(data, maxEdge, opts = {}) {
      let img = native.createFromBuffer(data)
      if (img.isEmpty()) return passThrough(data)
      const { width, height } = img.getSize()
      const longEdge = Math.max(width, height)
      if (longEdge > maxEdge) {
        const scale = maxEdge / longEdge
        img = img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' })
      }
      const jpeg = opts.format === 'jpeg'
      const out = jpeg ? img.toJPEG(TEXT_MODEL_JPEG_QUALITY) : img.toPNG()
      if (out.length === 0) return passThrough(data)
      return { mime: jpeg ? 'image/jpeg' : 'image/png', data: out }
    },
    size(data) {
      return native.createFromBuffer(data).getSize()
    },
    crop(data, area) {
      const img = decoded(native, data)
      const out = img.crop(cropPixels(area, img.getSize())).toPNG()
      if (out.length === 0) throw new UnreadableImageError('The cropped image came out empty')
      return out
    },
    layoutGuide(data) {
      const img = decoded(native, data)
      const size = img.getSize()
      const out = native.createFromBitmap(layoutGuideBitmap(img.toBitmap(), size.width, size.height), size).toPNG()
      if (out.length === 0) throw new UnreadableImageError('The layout guide came out empty')
      return out
    }
  }
}

/** The decoded image, or `UnreadableImageError` naming why it could not be read. */
function decoded(native: NativeImageFactory, data: Buffer): NativeImageLike {
  const img = native.createFromBuffer(data)
  if (img.isEmpty()) {
    const mime = data.length > 0 ? sniffImageMime(data) : null
    throw new UnreadableImageError(mime === 'image/webp' || mime === 'image/gif' ? `A ${mime.slice(6).toUpperCase()} image can't be cropped: use png or jpg` : 'The image is corrupt or truncated')
  }
  return img
}

/** `area` in whole pixels of an image `size`, inside it and at least one pixel each way. */
function cropPixels(area: CropArea, size: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const edge = (f: number, n: number): number => Math.min(n, Math.max(0, Math.round(f * n)))
  const x = Math.min(edge(area.x, size.width), size.width - 1)
  const y = Math.min(edge(area.y, size.height), size.height - 1)
  return { x, y, width: Math.max(1, edge(area.x + area.width, size.width) - x), height: Math.max(1, edge(area.y + area.height, size.height) - y) }
}

/**
 * Only formats the decoder cannot read at all (WebP, GIF) pass through. A PNG or JPEG it fails on is corrupt or
 * truncated, and sending it on would earn a 400 on every turn.
 */
function passThrough(data: Buffer): { mime: string; data: Buffer } {
  const mime = data.length > 0 ? sniffImageMime(data) : null
  if (mime === 'image/png' || mime === 'image/jpeg') throw new UnreadableImageError('The image is corrupt or truncated')
  if (mime === null) throw new UnreadableImageError()
  return { mime, data }
}

export interface IdentityImageOps extends ImageOps {
  /** Every `downscale` call, in order (`format` only when one was asked for). */
  calls: { maxEdge: number; bytes: number; format?: 'png' | 'jpeg' }[]
  /** The byte length of every image made into a layout guide, in order. */
  guided: number[]
}

/** Test double: returns the input unchanged (mime sniffed from the bytes, png when unknown), reads PNG sizes, records calls. A crop and a layout guide are the input too. */
export function createIdentityImageOps(): IdentityImageOps {
  const calls: IdentityImageOps['calls'] = []
  const guided: number[] = []
  return {
    calls,
    guided,
    crop: (data) => data,
    layoutGuide(data) {
      guided.push(data.length)
      return data
    },
    async downscale(data, maxEdge, opts = {}) {
      calls.push({ maxEdge, bytes: data.length, ...(opts.format ? { format: opts.format } : {}) })
      return { mime: sniffImageMime(data) ?? 'image/png', data }
    },
    size(data) {
      if (data.length >= 24 && data.subarray(0, 8).equals(PNG_SIGNATURE)) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
      return { width: 0, height: 0 }
    }
  }
}

/** The image is permanently unusable rather than briefly unreadable: gone, not a file, outside the project. */
function isGone(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code: unknown }).code : undefined
  return isNotFound(error) || code === 'EISDIR' || error instanceof PathEscapeError
}

/**
 * Reads a project image (path validated by `resolveAsset`) and shrinks it for a text model (JPEG). Rejects with
 * `ImageUnavailableError` when the image is gone, outside the project, empty or undecodable, so a replayed history
 * that still names it can carry a note instead. Other failures (a locked file, ...) propagate.
 */
export async function loadImageForTextModel(ctx: ProjectContext, imageOps: ImageOps, relPath: string): Promise<{ mime: string; base64: string }> {
  let data: Buffer
  try {
    data = await fs.promises.readFile(ctx.paths.resolveAsset(relPath))
  } catch (error) {
    if (isGone(error)) throw new ImageUnavailableError(relPath, error instanceof Error ? error.message : String(error))
    throw error
  }
  if (data.length === 0) throw new ImageUnavailableError(relPath, 'the file is empty')
  let out: { mime: string; data: Buffer }
  try {
    out = await imageOps.downscale(data, MAX_TEXT_MODEL_IMAGE_EDGE, { format: 'jpeg' })
  } catch (error) {
    if (error instanceof UnreadableImageError) throw new ImageUnavailableError(relPath, error.message)
    throw error
  }
  if (out.data.length === 0) throw new ImageUnavailableError(relPath, 'the image could not be decoded')
  return { mime: out.mime, base64: out.data.toString('base64') }
}
