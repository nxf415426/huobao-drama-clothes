import { z } from 'zod'

export function getScriptScenes(script = '') {
  return scriptSceneSections(script).map(({ key, title }) => ({ key, title }))
}

export function scriptSceneSections(script = '') {
  const scenes: { key: string; title: string; lines: string[] }[] = []
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const line of script.split(/\r?\n/)) {
    const match = /^\s*(?:#{1,6}\s+)?(S\d{2,})\b\s*[|｜:：]?\s*(.*)$/i.exec(line)
    if (match) {
      const key = match[1].toUpperCase()
      if (seen.has(key)) duplicates.add(key)
      seen.add(key)
      scenes.push({ key, title: match[2].trim(), lines: [] })
    }
    scenes.at(-1)?.lines.push(line)
  }
  return scenes.filter(scene => !duplicates.has(scene.key)).map(({ key, title, lines }) => ({ key, title, text: lines.join('\n') }))
}

export const costumeId = z.union([z.literal('default'), z.uuid()])
export const costumeChoices = z.record(z.string().regex(/^[1-9]\d*$/), costumeId)
export const sceneCostumeChoices = z.record(z.string().regex(/^S\d{2,}$/), costumeChoices)

export const costumeVariants = z.array(z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(60),
  image_url: z.string().regex(/^(?:https?:\/\/|\/?static\/)[^\s]+$/i).max(2048),
})).refine(items => new Set(items.map(item => item.id)).size === items.length)
