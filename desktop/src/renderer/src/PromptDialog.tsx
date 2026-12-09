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
  // 固定后缀（如 ".mp4"）：输入框只编辑主文件名，提交时自动拼回。
  lockedSuffix?: string;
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
    const suffix = request?.lockedSuffix ?? '';
    let next = value.trim();
    if (!next) return;
    // 允许直接粘贴完整文件名；主名已带后缀时不再重复追加。
    if (suffix && next.toLowerCase().endsWith(suffix.toLowerCase())) {
      next = next.slice(0, -suffix.length).trim();
      if (!next) return;
    }
    finish(`${next}${suffix}`);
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
            <div className="promptfield">
              <input
                ref={inputRef}
                className="promptinput"
                value={value}
                placeholder={request.placeholder ?? ''}
                onChange={(event) => setValue(event.target.value)}
              />
              {request.lockedSuffix ? (
                <span className="promptsuffix" title="扩展名不可修改">
                  {request.lockedSuffix}
                </span>
              ) : null}
            </div>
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
