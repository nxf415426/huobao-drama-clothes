/**
 * Agent 聊天路由 — 非流式版本
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { validAgentTypes } from '../agents/index.js'
import { buildAgentRequestContext } from '../agents/context.js'
import { mastra } from '../mastra/index.js'
import { success, badRequest } from '../utils/response.js'
import { logTaskError, logTaskPayload, logTaskProgress, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { commitStoryboardDraft, publishStoryboardDraft, startStoryboardDraft } from '../agents/tools/storyboard-tools.js'
import { findContinuityEvidence } from '../services/continuity-evidence.js'

const app = new Hono()

const continuityRequest = z.object({
  storyboard_id: z.number().int().positive(), keywords: z.string().trim().min(1).max(200),
  aliases: z.string().trim().max(120).optional(),
  analyze: z.boolean().optional(), model: z.string().optional(), config_id: z.number().optional(),
})
const continuityResult = z.object({
  findings: z.array(z.object({ message: z.string().trim().min(1).max(600), evidence_id: z.string() })).max(5),
})

app.post('/continuity/check', async c => {
  const request = continuityRequest.safeParse(await c.req.json().catch(() => null))
  if (!request.success) return badRequest(c, '请选择分镜并输入检索关键词')
  const { storyboard_id, keywords, aliases, analyze, model, config_id } = request.data
  try {
    const { episode_id, drama_id, current, evidence } = findContinuityEvidence(storyboard_id, keywords, aliases)
    if (!analyze || !evidence.length) return success(c, { evidence, findings: [], analyzed: false })
    const requestContext = buildAgentRequestContext({ episodeId: episode_id, dramaId: drama_id, modelOverride: model, textConfigId: config_id })
    const result = await mastra.getAgent('continuity_checker').generate(JSON.stringify({ current, evidence }), { requestContext })
    const output = result.text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '')
    let parsed: z.infer<typeof continuityResult>
    try { parsed = continuityResult.parse(JSON.parse(output)) }
    catch { return badRequest(c, '文本模型没有返回可核验的检查结果，请重试') }
    if (parsed.findings.some(finding => !evidence.some(source => source.id === finding.evidence_id))) {
      return badRequest(c, '文本模型返回了未经检索的出处，请重试')
    }
    return success(c, { evidence, findings: parsed.findings, analyzed: true })
  } catch (error) { return badRequest(c, (error as Error).message) }
})

app.post('/storyboard-drafts/commit', async c => {
  const body = await c.req.json().catch(() => null)
  if (typeof body?.token !== 'string' || !Number.isSafeInteger(body.episode_id)) return badRequest(c, '分镜草稿无效')
  try { return success(c, commitStoryboardDraft(body.token, body.episode_id)) }
  catch (error) { return badRequest(c, (error as Error).message) }
})

// Mastra v1.17 的 ToolCallChunk / ToolResultChunk 结构：
// { type: 'tool-call', payload: { toolCallId, toolName, args } }
// { type: 'tool-result', payload: { toolCallId, toolName, result, isError } }
function normalizeToolName(entry: any) {
  return entry?.payload?.toolName
    || entry?.toolName
    || entry?.tool?.toolName
    || entry?.tool?.id
    || entry?.name
    || entry?.type
    || null
}

function normalizeToolResult(entry: any) {
  const result = entry?.payload?.result ?? entry?.result ?? entry?.payload?.output ?? entry?.output ?? entry?.data ?? null
  return typeof result === 'string' ? result : JSON.stringify(result)
}

// POST /agent/:type/chat — 非流式 Agent 对话
app.post('/:type/chat', async (c) => {
  const agentType = c.req.param('type')
  if (!validAgentTypes.includes(agentType)) {
    return badRequest(c, `无效的 Agent 类型：${agentType}`)
  }

  const body = await c.req.json()
  const { message, drama_id, episode_id } = body

  logTaskStart('Agent', agentType, {
    dramaId: drama_id,
    episodeId: episode_id,
    message,
  })
  logTaskPayload('Agent', `${agentType} input`, body)

  if (!episode_id || !drama_id) {
    logTaskError('Agent', agentType, { reason: 'missing drama_id or episode_id' })
    return badRequest(c, '需要 drama_id 与 episode_id')
  }

  const agent = mastra.getAgent(agentType)
  if (!agent) {
    logTaskError('Agent', agentType, { reason: 'agent not found' })
    return badRequest(c, 'Agent 不存在')
  }

  const requestContext = buildAgentRequestContext({
    episodeId: episode_id,
    dramaId: drama_id,
    modelOverride: body.model || undefined,
    textConfigId: body.config_id || undefined,
  })

  const startTime = performance.now()

  try {
    const draft = agentType === 'storyboard_breaker'
      ? startStoryboardDraft(episode_id, drama_id, typeof body.script_scene_key === 'string' ? body.script_scene_key : undefined)
      : undefined
    if (draft) requestContext.set('storyboardDraft' as never, draft as never)
    const result = await agent.generate(
      [{ role: 'user', content: message }],
      { maxSteps: 20, requestContext },
    )

    const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
    logTaskSuccess('Agent', agentType, { elapsedSeconds: elapsed })

    // 收集所有 tool calls 和 results
    const toolCalls = result.toolCalls || []
    const toolResults = result.toolResults || []
    const normalizedToolCalls = toolCalls.map((tc: any) => ({
      toolName: normalizeToolName(tc),
      args: tc?.payload?.args ?? tc?.args ?? tc?.input ?? null,
    }))
    const normalizedToolResults = toolResults.map((tr: any) => ({
      toolName: normalizeToolName(tr),
      result: normalizeToolResult(tr),
    }))

    logTaskProgress('Agent', 'tool-summary', {
      agentType,
      toolCalls: normalizedToolCalls.map((tc: any) => tc.toolName),
      toolResults: normalizedToolResults.map((tr: any) => tr.toolName),
    })
    logTaskPayload('Agent', `${agentType} tool-results`, normalizedToolResults)

    return success(c, {
      type: 'done',
      storyboard_draft: draft ? publishStoryboardDraft(draft) : undefined,
      text: result.text || '',
      toolCalls: normalizedToolCalls,
      toolResults: normalizedToolResults,
    })
  } catch (err: any) {
    const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
    logTaskError('Agent', agentType, { elapsedSeconds: elapsed, error: err.message })
    console.error(err.stack || err)
    return badRequest(c, err.message || 'Agent 执行失败')
  }
})

// GET /agent/:type/debug
app.get('/:type/debug', async (c) => {
  const agentType = c.req.param('type')
  if (!validAgentTypes.includes(agentType)) return badRequest(c, '无效的 Agent 类型')
  return success(c, { agent_type: agentType, valid: true })
})

export default app
