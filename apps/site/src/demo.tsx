import { useEffect, useId, useRef, useState } from "react"
import { ArrowUp, ChevronDown, MessageSquare, PanelLeft, RotateCcw, Search, SquarePen } from "lucide-react"
import type { Copy } from "@magi/i18n/site"
import { webApp } from "./release"

const models = ["Gemini", "GPT", "Claude"] as const
type Model = (typeof models)[number]

function ModelIcon({ model }: { model: Model }) {
  const gradient = useId()
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      {model === "Gemini" && (
        <>
          <defs>
            <linearGradient id={gradient} x2="1" y2="1">
              <stop stopColor="#e56875" />
              <stop offset=".5" stopColor="#646aee" />
              <stop offset="1" stopColor="#13b8ef" />
            </linearGradient>
          </defs>
          <path fill={`url(#${gradient})`} d="M12 0Q13 11 24 12Q13 13 12 24Q11 13 0 12Q11 11 12 0" />
        </>
      )}
      {model === "GPT" &&
        Array.from({ length: 6 }, (_, i) => (
          <path
            key={i}
            transform={`rotate(${i * 60} 12 12)`}
            d="M8.5 14V7a5.5 5.5 0 0 1 10.1-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        ))}
      {model === "Claude" &&
        Array.from({ length: 13 }, (_, i) => (
          <path
            key={i}
            transform={`rotate(${(i * 360) / 13} 12 12)`}
            d={`M12 12l.7 -${i % 2 ? 10 : 8}`}
            stroke="#d57750"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        ))}
    </svg>
  )
}

function Conversation({ chat, text }: { chat: Copy["chats"][number]; text: Copy }) {
  const [history, setHistory] = useState<Model[]>(["Gemini"])
  const [selected, setSelected] = useState<Model>("GPT")
  const log = useRef<HTMLDivElement>(null)
  const review = useRef<HTMLDetailsElement>(null)
  const next = chat.turns[history.length]
  useEffect(() => {
    const node = log.current!
    node.scrollTo({
      top: history.length === 1 ? 0 : node.scrollHeight,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    })
  }, [history.length])

  function reset() {
    if (review.current) review.current.open = false
    setHistory(["Gemini"])
    setSelected("GPT")
  }
  function send() {
    const turns = [...history, selected]
    setHistory(turns)
    setSelected(models.find((model) => !turns.includes(model)) ?? "Gemini")
  }
  return (
    <div className="conversation">
      <div className="demo-bar flex items-center justify-between">
        <strong>{chat.title}</strong>
        {history.length > 1 && (
          <button className="icon" onClick={reset} title={text.replay} aria-label={text.replay}>
            <RotateCcw size={16} />
          </button>
        )}
      </div>
      <div ref={log} className="messages" role="log" aria-label={text.demo} tabIndex={0}>
        {history.map((model, i) => {
          const [prompt, response, ...details] = chat.turns[i]
          return (
            <div className="exchange" key={i}>
              <p className="bubble">{prompt}</p>
              <div className="speaker flex items-center gap-2">
                <ModelIcon model={model} />
                {model}
              </div>
              <p>{response}</p>
              {details.map((line) => {
                const [day, description] = line.split(" · ")
                return (
                  <p key={day} className="detail">
                    <strong>{day}</strong> · {description}
                  </p>
                )
              })}
              {i === 0 && chat.review && (
                <details
                  className="review"
                  ref={review}
                  onToggle={(event) => {
                    const panel = event.currentTarget
                    if (panel.open) panel.scrollIntoView({ block: "nearest" })
                  }}
                >
                  <summary>
                    <span />
                    {text.review}
                    <ChevronDown size={13} />
                  </summary>
                  <dl>
                    {chat.review.map(([name, note]) => (
                      <div key={name}>
                        <dt>{name}</dt>
                        <dd>{note}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </div>
          )
        })}
      </div>
      {next ? (
        <div className="composer">
          <p>{next[0]}</p>
          <div className="flex items-center justify-between">
            <div className="models flex items-center" role="group" aria-label={text.model}>
              {models.map((model) => (
                <button
                  key={model}
                  aria-pressed={model === selected}
                  aria-label={model}
                  onClick={() => setSelected(model)}
                >
                  <ModelIcon model={model} />
                  <span>{model}</span>
                </button>
              ))}
            </div>
            <button
              className="send"
              aria-label={`${text.send} ${selected}`}
              title={`${text.send} ${selected}`}
              onClick={send}
            >
              <ArrowUp size={19} />
            </button>
          </div>
        </div>
      ) : (
        <div className="demo-end flex items-center justify-center gap-4">
          <button onClick={reset} autoFocus>
            <RotateCcw size={16} />
            {text.replay}
          </button>
          <a href={webApp}>
            <SquarePen size={16} />
            {text.newChat}
          </a>
        </div>
      )}
    </div>
  )
}

export function Demo({ text }: { text: Copy }) {
  const [chat, setChat] = useState(0)
  const [query, setQuery] = useState("")
  const [collapsed, setCollapsed] = useState(false)
  const results = text.chats
    .map(({ title }, index) => ({ title, index }))
    .filter(({ title }) => title.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <figure className="demo mx-auto" aria-label={text.demo}>
      <div className="frame">
        <div className="window" data-collapsed={collapsed}>
          <div className="sidebar">
            <div className="chrome flex items-center justify-between">
              <span className="dots flex gap-2" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <button
                className="icon"
                aria-label={text.sidebar}
                aria-expanded={!collapsed}
                onClick={() => setCollapsed(!collapsed)}
              >
                <PanelLeft size={17} />
              </button>
            </div>
            <div className="history">
              <a href={webApp}>
                <SquarePen size={16} />
                {text.newChat}
              </a>
              <label>
                <Search size={16} />
                <input
                  type="search"
                  aria-label={text.search}
                  placeholder={text.search}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <p>{text.recent}</p>
              {results.map(({ title, index }) => (
                <button key={title} aria-pressed={index === chat} onClick={() => setChat(index)}>
                  <MessageSquare size={15} />
                  {title}
                </button>
              ))}
              {!results.length && <p role="status">{text.noResults}</p>}
            </div>
          </div>
          <label className="mobile-chat">
            {text.chats[chat].title}
            <ChevronDown size={15} />
            <select aria-label={text.recent} value={chat} onChange={(event) => setChat(Number(event.target.value))}>
              {text.chats.map(({ title }, index) => (
                <option value={index} key={title}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <Conversation key={chat} chat={text.chats[chat]} text={text} />
        </div>
      </div>
      <figcaption>
        <strong>{text.demo}</strong> {text.demoHint}
      </figcaption>
    </figure>
  )
}
