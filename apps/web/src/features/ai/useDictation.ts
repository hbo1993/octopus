import { useEffect, useRef, useState } from "react"

/** The parts of the Web Speech API used here (Chrome and Safari still expose it with a webkit prefix). */
interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
  start(): void
  stop(): void
}
type RecognitionConstructor = new () => Recognition

function recognitionClass(): RecognitionConstructor | undefined {
  const scope = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition
}

/**
 * Dictation into a text field with the browser's speech recognition. The browser's provider (Google in
 * Chrome, Microsoft in Edge, Apple or the device in Safari) hears the audio; Octopus never receives it.
 */
export function useDictation(text: string, setText: (text: string) => void) {
  const [listening, setListening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const recognition = useRef<Recognition | null>(null)
  const supported = typeof window !== "undefined" && recognitionClass() !== undefined
  useEffect(() => () => recognition.current?.stop(), [])

  const start = () => {
    const Klass = recognitionClass()
    if (!Klass) return
    const base = text.trim() ? `${text.trimEnd()} ` : ""
    const r = new Klass()
    r.lang = navigator.language || "en-US"
    r.continuous = true
    r.interimResults = true
    r.onresult = (event) => {
      let spoken = ""
      for (let i = 0; i < event.results.length; i++) spoken += event.results[i][0].transcript
      setText(base + spoken.trimStart())
    }
    r.onerror = (event) => setError(event.error === "not-allowed" || event.error === "service-not-allowed"
      ? "Allow the microphone for this site to dictate." : "Dictation stopped. Try again.")
    r.onend = () => setListening(false)
    recognition.current = r
    setError(null)
    setListening(true)
    r.start()
  }
  const stop = () => recognition.current?.stop()
  return { supported, listening, error, toggle: () => (listening ? stop() : start()), stop }
}
