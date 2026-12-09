/**
 * English speaker: adds one speaker button to each assistant reply and reads
 * that reply's English aloud with the browser's speech synthesis. Chinese text
 * acts as a separator, so English quoted inside Chinese prose is still read;
 * code fences and table rows are skipped.
 * @module @local/english-speaker/client
 */

window.__ModuleLoader__.load({
  id: '@zzfusheng/dsh-english-speaker',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this plugin. */
    const NS = 'englishSpeaker'

    const zh = {
      play: '朗读英文',
      stop: '停止朗读',
      hint: '朗读这条回复里的英文句子',
      empty: '这条回复没有可朗读的英文',
      unsupported: '此浏览器没有可用的语音合成',
      selectionPlay: '朗读选中',
      selectionStop: '停止',
      list: '逐句听',
      panelTitle: '这条回复的英文句子',
      panelClose: '关闭',
      playAll: '全部播放',
      sentence: '播放这句',
    }
    const en = {
      play: 'Read English aloud',
      stop: 'Stop reading',
      hint: 'Read the English sentences in this reply aloud',
      empty: 'This reply has no English to read',
      unsupported: 'Speech synthesis is unavailable in this browser',
      selectionPlay: 'Read aloud',
      selectionStop: 'Stop',
      list: 'Sentences',
      panelTitle: 'English sentences in this reply',
      panelClose: 'Close',
      playAll: 'Play all',
      sentence: 'Play this sentence',
    }

    /** Text-interaction id, which also keys the floating surface renderer. */
    const INTERACTION_ID = 'english-speaker'
    /** Reading owner used when the spoken text is a selection rather than a reply. */
    const SELECTION_ID = 'selection'

    /**
     * Han, Kana, Hangul, their punctuation, and fullwidth forms. A run of these
     * separates English fragments instead of vetoing the line, because replies
     * quote English inside Chinese sentences.
     */
    const CJK_RUN = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]+/g
    /** List bullets and ordered-list markers the engine would otherwise speak. */
    const LIST_MARK = /^\s*(?:[-*+>]+|\d+[.)]|#{1,6})\s*/
    /** Inline markdown emphasis the engine would read as noise. */
    const INLINE_MARK = /[*_`~]+/g
    /** Leading punctuation left by a Chinese delimiter. */
    const LEADING_PUNCT = /^[^\p{L}\p{N}"'(]+/u

    /**
     * Collect the spoken English sentences of one reply.
     * @param text - plain text of the reply.
     * @returns sentences in reading order; empty when the reply has no English.
     */
    function englishSentences(text) {
      const sentences = []
      let inFence = false
      for (const raw of String(text === undefined || text === null ? '' : text).split(/\r?\n/)) {
        const trimmed = raw.trim()
        if (trimmed.indexOf('```') === 0) {
          inFence = !inFence
          continue
        }
        if (inFence) continue
        if (trimmed.charAt(0) === '|') continue
        for (const fragment of raw.replace(CJK_RUN, '\n').split(/\n+/)) {
          const piece = fragment
            .replace(INLINE_MARK, ' ')
            .replace(LIST_MARK, '')
            .replace(/\s+/g, ' ')
            .replace(LEADING_PUNCT, '')
            .trim()
          if (piece === '') continue
          for (const part of piece.split(/(?<=[.!?…])\s+/)) {
            const sentence = part.trim()
            if (sentence === '' || !/[A-Za-z]{2,}/.test(sentence)) continue
            if (sentence.split(' ').length < 2) continue
            sentences.push(sentence)
          }
        }
      }
      return sentences
    }

    /** Per-blocks extraction cache so a streaming reply parses each version once. */
    const textCache = new WeakMap()

    /**
     * English of one Assistant content-block array, cached by that array.
     * @param blocks - Assistant content blocks.
     * @returns sentences joined by a newline, or an empty string.
     */
    function replyEnglish(blocks) {
      const cached = textCache.get(blocks)
      if (cached !== undefined) return cached
      const text = blocks
        .filter(block => block && block.kind === 'text')
        .map(block => (block.text === undefined || block.text === null ? '' : block.text))
        .join('\n')
      const value = englishSentences(text).join('\n')
      textCache.set(blocks, value)
      return value
    }

    /**
     * Read one assistant message's English, keyed by durable message id.
     * Returns a string so a selector sees a value-stable snapshot.
     * @param snapshot - Chat snapshot of the current Session.
     * @param messageId - target assistant message.
     * @returns the sentences joined by a newline, or an empty string.
     */
    function englishForMessage(snapshot, messageId) {
      if (!snapshot || !snapshot.nodes || typeof snapshot.nodes.values !== 'function') return ''
      for (const node of snapshot.nodes.values()) {
        const data = node && node.data
        const final = data && data.finalNode
        if (!final || final.messageId !== messageId) continue
        if (!Array.isArray(data.blocks)) return ''
        return replyEnglish(data.blocks)
      }
      return ''
    }

    /** Buttons currently mounted, notified when the reading owner changes. */
    const listeners = new Set()
    /** Message whose sentences are being read, or null. */
    let speakingId = null

    /** Reading owner used when the sentence panel plays. */
    const PANEL_ID = 'panel'
    /** Sentence panel state; replaced on change so subscribers see a new value. */
    let panel = { open: false, messageId: '', sentences: [], playing: -1 }
    const panelListeners = new Set()

    /**
     * Replace the panel state and notify its subscribers.
     * @param next - complete next state.
     */
    function setPanel(next) {
      panel = next
      for (const listener of panelListeners) listener()
    }

    /** @returns the current panel state. */
    function panelSnapshot() { return panel }

    /**
     * Subscribe to panel state changes.
     * @param listener - called after each replacement.
     * @returns the unsubscribe function.
     */
    function subscribePanel(listener) {
      panelListeners.add(listener)
      return () => { panelListeners.delete(listener) }
    }

    function notify() {
      for (const listener of listeners) listener()
    }

    function release(messageId) {
      if (speakingId !== messageId) return
      speakingId = null
      notify()
    }

    /** Speaking rate: slower than the engine default so consonants stay audible. */
    const SPEECH_RATE = 0.82
    /** Pause between sentences, so a reply does not sound like one long run-on. */
    const SENTENCE_GAP_MS = 520
    /** Bumped by every stop, so callbacks of an abandoned queue cannot resume it. */
    let speechToken = 0

    function notify() {
      for (const listener of listeners) listener()
    }

    function release(messageId) {
      if (speakingId !== messageId) return
      speakingId = null
      notify()
    }

    function stopSpeaking() {
      if (typeof window === 'undefined' || !window.speechSynthesis) return
      speechToken += 1
      window.speechSynthesis.cancel()
      if (panel.open && panel.playing !== -1) setPanel({ ...panel, playing: -1 })
      if (speakingId !== null) {
        speakingId = null
        notify()
      }
    }

    /**
     * Read sentences one after another, pausing between them.
     * @param sentences - sentences in reading order.
     * @param onSentence - called with the index about to be spoken.
     * @param onDone - called after the last sentence ends or fails.
     * @returns whether the engine accepted the reading.
     */
    function startReading(sentences, onSentence, onDone) {
      const synth = typeof window === 'undefined' ? undefined : window.speechSynthesis
      if (!synth || typeof window.SpeechSynthesisUtterance !== 'function') return false
      speechToken += 1
      const token = speechToken
      synth.cancel()
      const voice = pickEnglishVoice()
      const step = (index) => {
        if (token !== speechToken) return
        if (index >= sentences.length) {
          onDone()
          return
        }
        onSentence(index)
        const utterance = new window.SpeechSynthesisUtterance(sentences[index])
        utterance.lang = voice === undefined ? 'en-US' : voice.lang
        if (voice !== undefined) utterance.voice = voice
        utterance.rate = SPEECH_RATE
        utterance.pitch = 1
        let advanced = false
        let guard = 0
        const advance = () => {
          if (advanced) return
          advanced = true
          window.clearTimeout(guard)
          if (token !== speechToken) return
          window.setTimeout(() => step(index + 1), SENTENCE_GAP_MS)
        }
        utterance.onend = advance
        utterance.onerror = advance
        synth.speak(utterance)
        // A cancelled or dropped queue may never report end; move on once idle.
        guard = window.setTimeout(() => {
          if (token !== speechToken) return
          if (synth.speaking || synth.pending) return
          advance()
        }, 2500)
      }
      step(0)
      return true
    }

    /**
     * Play the panel list from one index, marking the spoken row as it goes.
     * @param sentences - sentences to play.
     * @param from - first index to play.
     */
    function playSequence(sentences, from) {
      const list = from > 0 ? sentences.slice(from) : sentences
      const started = startReading(list, (index) => {
        if (panel.open) setPanel({ ...panel, playing: from + index })
      }, () => {
        speakingId = null
        notify()
        if (panel.open) setPanel({ ...panel, playing: -1 })
      })
      if (!started) return
      speakingId = PANEL_ID
      notify()
    }

    /**
     * Speak one reply's sentences, cancelling any previous reading.
     * @param messageId - message that owns this reading.
     * @param sentences - English sentences to read.
     * @returns whether the engine started.
     */
    function speak(messageId, sentences) {
      const started = startReading(sentences, () => {}, () => { release(messageId) })
      if (!started) return false
      speakingId = messageId
      notify()
      return true
    }

    const CSS = [
      '.dsh-engspeak{display:inline-flex;align-items:center;justify-content:center;',
      'width:28px;height:28px;padding:0;margin:0;border:0;border-radius:6px;',
      'background:transparent;color:inherit;cursor:pointer;',
      'appearance:none;-webkit-appearance:none;',
      'transition:background-color .12s ease,color .12s ease,opacity .12s ease}',
      '.dsh-engspeak:hover:not(:disabled),.dsh-engspeak[data-speaking="true"]{',
      'background:var(--dsw-alias-interactive-bg-hover,color-mix(in srgb,currentColor 12%,transparent))}',
      '.dsh-engspeak:disabled{opacity:.4;cursor:default}',
      '.dsh-engspeak:focus-visible{outline:2px solid currentColor;outline-offset:1px}',
      '.dsh-engspeak svg{display:block}',
      '.dsh-engspeak-pill{display:inline-flex;align-items:center;gap:6px;height:30px;',
      'padding:0 12px;border:1px solid var(--dsw-alias-border-l2,color-mix(in srgb,currentColor 18%,transparent));',
      'border-radius:999px;background:var(--dsw-alias-button-floating-fill,#fff);',
      'color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;line-height:1;',
      'cursor:pointer;box-shadow:0 4px 14px color-mix(in srgb,#000 16%,transparent);',
      'appearance:none;-webkit-appearance:none;white-space:nowrap}',
      '.dsh-engspeak-pill:hover{background:var(--dsw-alias-button-floating-hover,#f1f1f1)}',
      '.dsh-engspeak-pill[data-speaking="true"]{background:var(--dsw-alias-button-ghost-active-fill,#e8f0ff);',
      'border-color:var(--dsw-alias-border-selected,currentColor)}',
      '.dsh-engspeak-pill:focus-visible{outline:2px solid currentColor;outline-offset:1px}',
      '.dsh-engspeak-pill svg{display:block}',
      '.dsh-engspeak-panel{position:fixed;right:20px;bottom:20px;z-index:70;display:flex;flex-direction:column;',
      'width:min(380px,calc(100vw - 32px));max-height:56vh;overflow:hidden;',
      'border:1px solid var(--dsw-alias-border-l2,color-mix(in srgb,currentColor 16%,transparent));',
      'border-radius:12px;background:var(--dsw-alias-bg-layer-2,#fff);',
      'color:var(--dsw-alias-label-primary,inherit);',
      'box-shadow:0 12px 32px color-mix(in srgb,#000 22%,transparent)}',
      '.dsh-engspeak-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;',
      'padding:10px 12px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit);',
      'border-bottom:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,currentColor 10%,transparent))}',
      '.dsh-engspeak-panel-actions{display:flex;align-items:center;gap:2px}',
      '.dsh-engspeak-panel-btn{height:24px;padding:0 8px;border:0;border-radius:6px;background:transparent;',
      'color:inherit;font:inherit;font-size:12px;cursor:pointer}',
      '.dsh-engspeak-panel-btn:hover{background:var(--dsw-alias-button-floating-hover,color-mix(in srgb,currentColor 12%,transparent))}',
      '.dsh-engspeak-panel-body{overflow:auto;padding:6px}',
      '.dsh-engspeak-row{display:flex;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:8px;',
      'background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1.45;',
      'text-align:left;cursor:pointer}',
      '.dsh-engspeak-row:hover{background:var(--dsw-alias-button-floating-hover,color-mix(in srgb,currentColor 10%,transparent))}',
      '.dsh-engspeak-row[data-playing="true"]{background:var(--dsw-alias-button-ghost-active-fill,color-mix(in srgb,currentColor 14%,transparent))}',
      '.dsh-engspeak-row-index{flex:none;min-width:18px;color:var(--dsw-alias-label-tertiary,inherit);font-variant-numeric:tabular-nums}',
    ].join('')

    function SpeakerGlyph() {
      return h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
      },
        h('path', { d: 'M8.6 2.9 5.1 5.6H2.7v4.8h2.4l3.5 2.7V2.9Z' }),
        h('path', { d: 'M11.1 5.8a3.1 3.1 0 0 1 0 4.4' }),
        h('path', { d: 'M12.9 4a5.2 5.2 0 0 1 0 8' }),
      )
    }

    function StopGlyph() {
      return h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        focusable: 'false',
      }, h('rect', { x: 4.9, y: 4.9, width: 6.2, height: 6.2, rx: 1.2, fill: 'currentColor' }))
    }

    function ListGlyph() {
      return h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
      },
        h('path', { d: 'M3 4.2h.01M3 8h.01M3 11.8h.01' }),
        h('path', { d: 'M6.5 4.2H13M6.5 8H13M6.5 11.8H13' }),
      )
    }

    /**
     * English of the newest reply in this Session.
     * @param snapshot - Chat snapshot.
     * @returns the sentences joined by a newline, or an empty string.
     */
    function lastReplyEnglish(snapshot) {
      if (!snapshot || !snapshot.nodes || typeof snapshot.nodes.values !== 'function') return ''
      let best = null
      let bestSeq = -Infinity
      for (const node of snapshot.nodes.values()) {
        const data = node && node.data
        if (!data || !Array.isArray(data.blocks)) continue
        const hasText = data.blocks.some(block => block && block.kind === 'text'
          && String(block.text === undefined || block.text === null ? '' : block.text).trim() !== '')
        if (!hasText) continue
        const seq = typeof node.anchorSeq === 'number' ? node.anchorSeq : 0
        if (seq > bestSeq) {
          best = data
          bestSeq = seq
        }
      }
      return best === null ? '' : replyEnglish(best.blocks)
    }

    /**
     * Composer-dock entry: opens the sentence panel for the newest reply.
     * Kept hook-free so a composition without the Chat hook adds nothing.
     * @param props - the Chat selector hook and the locale seat.
     * @returns the dock pill, or nothing.
     */
    function DockEntry(props) {
      if (typeof props.useChat !== 'function') return null
      return h(DockControl, props)
    }

    /**
     * The dock pill itself.
     * @param props - the Chat selector hook and the locale seat.
     * @returns the pill, or nothing when the newest reply has no English.
     */
    function DockControl(props) {
      const { t, useChat } = props
      const text = useChat(snapshot => lastReplyEnglish(snapshot))
      if (text === '') return null
      const open = () => {
        stopSpeaking()
        setPanel({ open: true, messageId: 'dock', sentences: text.split('\n'), playing: -1 })
      }
      return h('button', {
        type: 'button',
        className: 'dsh-engspeak dsh-engspeak-pill',
        title: t('list'),
        onClick: open,
      }, h(ListGlyph, null), h('span', null, t('list')))
    }

    /**
     * One reply's read-aloud control, inside the assistant IconActions row.
     * Kept hook-free so a composition without the Chat hook simply adds nothing.
     * @param props - owner message id, the Chat selector hook and the locale seat.
     * @returns the speaker button, or nothing.
     */
    function SpeakerButton(props) {
      if (typeof props.useChat !== 'function') return null
      return h(SpeakerControl, props)
    }

    /**
     * The control itself: reads the reply's English and drives the engine.
     * @param props - owner message id, the Chat selector hook and the locale seat.
     * @returns the button, disabled when there is nothing to read.
     */
    function SpeakerControl(props) {
      const { messageId, t, useChat } = props
      const text = useChat(snapshot => englishForMessage(snapshot, messageId))
      const supported = typeof window !== 'undefined'
        && !!window.speechSynthesis
        && typeof window.SpeechSynthesisUtterance === 'function'
      const [speaking, setSpeaking] = React.useState(() => speakingId === messageId)

      React.useEffect(() => {
        const sync = () => setSpeaking(speakingId === messageId)
        listeners.add(sync)
        sync()
        return () => { listeners.delete(sync) }
      }, [messageId])

      React.useEffect(() => () => {
        if (speakingId === messageId && window.speechSynthesis) {
          window.speechSynthesis.cancel()
          release(messageId)
        }
      }, [messageId])

      const empty = text === ''
      const sentences = empty ? [] : text.split('\n').filter(sentence => sentence !== '')
      const disabled = !supported || empty
      const onClick = () => {
        if (disabled) return
        if (speakingId === messageId) {
          stopSpeaking()
          return
        }
        if (sentences.length > 0) speak(messageId, sentences)
      }
      const listOpen = panel.open && panel.messageId === messageId
      const toggleList = () => {
        stopSpeaking()
        if (listOpen) {
          setPanel({ open: false, messageId: '', sentences: [], playing: -1 })
          return
        }
        setPanel({ open: true, messageId, sentences, playing: -1 })
      }

      let label = t('play')
      let title = t('hint')
      if (!supported) {
        label = t('unsupported')
        title = t('unsupported')
      } else if (empty) {
        label = t('empty')
        title = t('empty')
      } else if (speaking) {
        label = t('stop')
        title = t('stop')
      }

      return h(React.Fragment, null,
        h('button', {
          type: 'button',
          className: 'dsh-engspeak',
          'aria-label': label,
          'aria-pressed': speaking ? 'true' : 'false',
          'aria-disabled': disabled ? 'true' : undefined,
          disabled,
          title,
          'data-speaking': speaking ? 'true' : undefined,
          onClick,
        }, speaking ? h(StopGlyph, null) : h(SpeakerGlyph, null)),
        sentences.length > 1 ? h('button', {
          type: 'button',
          className: 'dsh-engspeak',
          'aria-label': t('list'),
          'aria-expanded': listOpen ? 'true' : 'false',
          'aria-disabled': disabled ? 'true' : undefined,
          disabled,
          title: t('list'),
          'data-speaking': listOpen ? 'true' : undefined,
          onClick: toggleList,
        }, h(ListGlyph, null)) : null,
      )
    }

    /**
     * Floating surface opened by selecting English text in the conversation.
     * The Host places it beside the selection; it reads exactly that selection.
     * @param props - the surface face (readText/dismiss) and the locale seat.
     * @returns the pill, or nothing when this browser cannot speak.
     */
    function SpeakSelection(props) {
      const { t, readText, dismiss } = props
      const [speaking, setSpeaking] = React.useState(() => speakingId === SELECTION_ID)

      React.useEffect(() => {
        const sync = () => setSpeaking(speakingId === SELECTION_ID)
        listeners.add(sync)
        sync()
        return () => { listeners.delete(sync) }
      }, [])

      const supported = typeof window !== 'undefined' && !!window.speechSynthesis
      if (!supported || typeof readText !== 'function') return null

      const onClick = () => {
        if (speakingId === SELECTION_ID) {
          stopSpeaking()
          return
        }
        const raw = readText()
        const sentences = raw === null || raw === undefined ? [] : englishSentences(raw)
        if (sentences.length === 0) {
          if (typeof dismiss === 'function') dismiss()
          return
        }
        speak(SELECTION_ID, sentences)
      }

      const label = speaking ? t('selectionStop') : t('selectionPlay')
      return h('button', {
        type: 'button',
        className: 'dsh-engspeak-pill',
        'aria-pressed': speaking ? 'true' : 'false',
        title: label,
        'data-speaking': speaking ? 'true' : undefined,
        onClick,
      },
        speaking ? h(StopGlyph, null) : h(SpeakerGlyph, null),
        h('span', null, label),
      )
    }

    /**
     * Sentence list for one reply: click a row to hear exactly that sentence.
     * Lives in the frame overlay so no message layout can clip it.
     * @param props - the locale seat.
     * @returns the panel, or nothing while closed.
     */
    function SentencePanel(props) {
      const state = React.useSyncExternalStore(subscribePanel, panelSnapshot, panelSnapshot)
      const { t } = props
      if (!state.open || state.sentences.length === 0) return null
      const close = () => {
        stopSpeaking()
        setPanel({ open: false, messageId: '', sentences: [], playing: -1 })
      }
      return h('div', {
        className: 'dsh-engspeak-panel',
        role: 'dialog',
        'aria-label': t('panelTitle'),
      },
        h('div', { className: 'dsh-engspeak-panel-head' },
          h('span', null, t('panelTitle')),
          h('div', { className: 'dsh-engspeak-panel-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-engspeak-panel-btn',
              onClick: () => playSequence(state.sentences, 0),
            }, t('playAll')),
            h('button', {
              type: 'button',
              className: 'dsh-engspeak-panel-btn',
              onClick: close,
              'aria-label': t('panelClose'),
              title: t('panelClose'),
            }, '×'),
          ),
        ),
        h('div', { className: 'dsh-engspeak-panel-body' },
          state.sentences.map((sentence, index) => h('button', {
            key: index,
            type: 'button',
            className: 'dsh-engspeak-row',
            title: t('sentence'),
            'data-playing': state.playing === index ? 'true' : undefined,
            onClick: () => playSequence(state.sentences, index),
          },
            h('span', { className: 'dsh-engspeak-row-index' }, String(index + 1) + '.'),
            h('span', null, sentence))),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'english-speaker: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'english-speaker: styles')
        ctx.effect(() => () => stopSpeaking(), 'english-speaker: stop on unload')
        ctx.effect(() => {
          const onKey = (event) => {
            if (event.key === 'Escape' && speakingId !== null) stopSpeaking()
          }
          window.addEventListener('keydown', onKey)
          return () => { window.removeEventListener('keydown', onKey) }
        }, 'english-speaker: escape stops reading')
        // Warm the voice list so the first click already has a voice to prefer.
        if (typeof window !== 'undefined' && window.speechSynthesis) {
          ctx.effect(() => {
            const warm = () => { window.speechSynthesis.getVoices() }
            warm()
            window.speechSynthesis.addEventListener('voiceschanged', warm)
            return () => { window.speechSynthesis.removeEventListener('voiceschanged', warm) }
          }, 'english-speaker: warm voices')
        }
        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'english-speaker',
          order: 5,
          locale: NS,
        }, SpeakerButton))

        // Selecting English anywhere in the transcript offers a read-aloud pill
        // beside the selection. The Host owns the gesture and the placement.
        ctx.inject(['uiConversation'], (scope) => {
          scope.effect(() => scope.uiConversation.interactions.register({
            id: INTERACTION_ID,
            onInteraction(request) {
              if (!request.hasSelection) return
              const raw = request.readText()
              if (raw === null || raw === undefined) return
              if (englishSentences(raw).length === 0) return
              request.open()
            },
          }), 'english-speaker: selection gesture')
        })
        ctx.slots.inject('conversation.chat.text-interaction', () => ctx.slots.register({
          name: 'conversation.chat.text-interaction',
          key: INTERACTION_ID,
          locale: NS,
        }, SpeakSelection))

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'english-speaker-dock',
          order: 2,
          locale: NS,
        }, DockEntry))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'english-speaker-panel',
          order: 40,
          locale: NS,
        }, SentencePanel))
      },
    }
  },
})
