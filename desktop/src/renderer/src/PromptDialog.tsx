import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode
} from 'react';

type PromptOptions = {
  title: string;
  initialValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
};

type PromptRequest = PromptOptions & {
  resolve: (value: string | null) => void;
};

type PromptFunction = (options: PromptOptions | string) => Promise<string | null>;

const PromptContext = createContext<PromptFunction | null>(null);

export function usePrompt() {
  const prompt = useContext(PromptContext);
  if (!prompt) throw new Error('usePrompt must be used within PromptProvider');
  return prompt;
}

export function PromptProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<PromptRequest | null>(null);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  function ask(options: PromptOptions | string): Promise<string | null> {
    const normalized = typeof options === 'string' ? { title: options } : options;
    return new Promise((resolve) => {
      setRequest({ ...normalized, resolve });
      setValue(normalized.initialValue ?? '');
    });
  }

  useEffect(() => {
    if (!request) return undefined;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [request]);

  function finish(result: string | null) {
    if (!request) return;
    request.resolve(result);
    setRequest(null);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = value.trim();
    if (!next) return;
    finish(next);
  }

  return (
    <PromptContext.Provider value={ask}>
      {children}
      {request ? (
        <div
          className="promptoverlay"
          role="dialog"
          aria-modal="true"
          aria-label={request.title}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) finish(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              finish(null);
            }
          }}
        >
          <form className="promptcard" onSubmit={submit}>
            <h3>{request.title}</h3>
            <input
              ref={inputRef}
              className="promptinput"
              value={value}
              placeholder={request.placeholder ?? ''}
              onChange={(event) => setValue(event.target.value)}
            />
            <div className="promptactions">
              <button type="button" className="secondary small" onClick={() => finish(null)}>
                {request.cancelText ?? '取消'}
              </button>
              <button type="submit" className="copybtn" disabled={!value.trim()}>
                {request.confirmText ?? '确定'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </PromptContext.Provider>
  );
}
