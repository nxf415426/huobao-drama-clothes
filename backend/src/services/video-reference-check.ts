import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import path from 'node:path'
import { getAbsolutePath } from '../utils/storage.js'
import { STORAGE_ROOT } from '../utils/paths.js'

export function localVideoReferencePath(url: string) {
  const file = path.resolve(getAbsolutePath(url))
  const relative = path.relative(path.resolve(STORAGE_ROOT), file)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('参考图不在素材目录中')
  }
  return file
}

export function validateVideoImageIndexes(prompt: string, count: number) {
  for (const match of prompt.matchAll(/@图片(\d+)/g)) {
    const index = Number(match[1])
    if (!Number.isSafeInteger(index) || index < 1 || index > count) {
      throw new Error(`视频提示词引用了不存在的参考图 ${match[0]}（当前有 ${count} 张）`)
    }
  }
}

export async function checkVideoReferenceFiles(prompt: string, urls: string[]) {
  validateVideoImageIndexes(prompt, urls.length)
  for (const [i, url] of urls.entries()) {
    if (!/^\/?static\//.test(url)) continue
    try {
      const file = localVideoReferencePath(url)
      if (!(await stat(file)).isFile()) throw new Error('not a file')
      await access(file, constants.R_OK)
    } catch {
      throw new Error(`参考图 ${i + 1} 无法读取，请重新上传或解绑该素材`)
    }
  }
}
