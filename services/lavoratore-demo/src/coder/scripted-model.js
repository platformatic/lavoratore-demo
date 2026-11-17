// A LanguageModelV4 with scripted answers, so the Coder needs no API key and the recovery tests are deterministic.
// Each model round consumes the next item of the script kept in the object's storage; without a script the model
// echoes the last user message. An item prefixed with "think:<text>;" also streams that text as reasoning, as a
// reasoning model would. It streams like a real provider, so the harness's codec runs on every call.

const usage = {
  inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: 1, total: 1 },
  outputTokens: { reasoning: undefined, text: 1, total: 1 }
}

// The text of the last user message of the prompt
function lastUserText (prompt) {
  for (let i = prompt.length - 1; i >= 0; i--) {
    const message = prompt[i]

    if (message.role !== 'user') {
      continue
    }

    if (typeof message.content === 'string') {
      return message.content
    }

    return message.content.filter(part => part.type === 'text').map(part => part.text).join(' ')
  }

  return ''
}

// The tool call an item of the script asks for, or null for a text answer
function toolCall (item) {
  if (item.startsWith('write:')) {
    const [, path, ...rest] = item.split(':')
    return { toolName: 'workspace_write', input: { path, content: rest.join(':') } }
  }

  if (item.startsWith('read:')) {
    return { toolName: 'workspace_read', input: { path: item.slice(5) } }
  }

  if (item.startsWith('count:')) {
    return { toolName: 'increment_counter', input: { name: item.slice(6) } }
  }

  return null
}

export class ScriptedModel {
  specificationVersion = 'v4'
  provider = 'scripted'
  modelId = 'scripted-1'
  supportedUrls = {}
  #next

  // next() returns the next item of the script, or undefined, and advances it
  constructor ({ next }) {
    this.#next = next
  }

  doGenerate () {
    throw new Error('The scripted model only streams.')
  }

  async doStream (options) {
    let item = this.#next()
    let reasoning = null
    const id = `scripted-${crypto.randomUUID()}`

    if (item?.startsWith('think:')) {
      const end = item.indexOf(';')
      reasoning = end === -1 ? item.slice(6) : item.slice(6, end)
      item = end === -1 ? undefined : item.slice(end + 1)
    }

    // The request stays in flight until the pod dies, or the step is aborted
    if (item === 'hang') {
      return {
        stream: new ReadableStream({
          start (controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] })
            controller.enqueue({ type: 'response-metadata', id })
            options.abortSignal?.addEventListener('abort', () => controller.error(new DOMException('The request was aborted.', 'AbortError')), { once: true })
          }
        })
      }
    }

    const parts = [{ type: 'stream-start', warnings: [] }, { type: 'response-metadata', id }]
    const call = item === undefined ? null : toolCall(item)

    if (reasoning) {
      parts.push({ type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', delta: reasoning }, { type: 'reasoning-end', id: 'r' })
    }

    if (call) {
      parts.push(
        { type: 'tool-call', toolCallId: `call-${id}`, toolName: call.toolName, input: JSON.stringify(call.input) },
        { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage }
      )
    } else {
      const text = item ?? `You said: ${lastUserText(options.prompt)}`

      parts.push(
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: text },
        { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }
      )
    }

    return {
      stream: new ReadableStream({
        start (controller) {
          for (const part of parts) {
            controller.enqueue(part)
          }

          controller.close()
        }
      })
    }
  }
}
