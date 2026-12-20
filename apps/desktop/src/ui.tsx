import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import {
  CircleAlert,
  Inbox,
  LoaderCircle,
  Search as SearchIcon,
  ShieldAlert,
  Unplug,
  X,
} from 'lucide-react';
import { ThemeToggleButton } from './ThemeToggleButton';
import './ui.css';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export type ButtonVariant = 'primary' | 'quiet' | 'ghost';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
}

const BUTTON_CLASS: Record<ButtonVariant, string> = {
  primary: 'primary-button',
  quiet: 'quiet-button',
  ghost: 'ghost-button',
};

export function Button({ variant = 'primary', className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`${BUTTON_CLASS[variant]} ${className}`.trim()} {...props} />;
}

export type BadgeTone = 'neutral' | 'success' | 'attention' | 'info';

export function StatusBadge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`ui-badge ui-badge-${tone}`}><i aria-hidden="true" />{children}</span>;
}

export function PageHeader({ eyebrow, title, description, actions }: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="ui-page-header">
      <p className="eyebrow">{eyebrow}</p>
      <div className="ui-page-heading-row">
        <div>
          <h1>{title}</h1>
          {description && <p className="ui-page-description">{description}</p>}
        </div>
        <div className="ui-page-actions">
          <ThemeToggleButton />
          {actions}
        </div>
      </div>
    </header>
  );
}

export type StateKind = 'loading' | 'empty' | 'error' | 'unavailable' | 'permission-denied';

const STATE_PRESET: Record<StateKind, { title: string; description: string; icon: typeof Inbox }> = {
  loading: { title: '正在加载', description: '正在读取本地数据。', icon: LoaderCircle },
  empty: { title: '暂无数据', description: '这里还没有可供展示的数据。', icon: Inbox },
  error: { title: '加载失败', description: '本次读取没有完成，请重试。', icon: CircleAlert },
  unavailable: { title: '尚未接入', description: '此功能还没有接入真实数据。', icon: Unplug },
  'permission-denied': { title: '权限不足', description: '需要授权后才能读取此内容。', icon: ShieldAlert },
};

export function StatePanel({ kind, title, description, action, className = '' }: {
  kind: StateKind;
  title?: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  const preset = STATE_PRESET[kind];
  const Icon = preset.icon;
  const role = kind === 'loading' || kind === 'empty' || kind === 'unavailable' ? 'status' : 'alert';
  return (
    <section
      className={`ui-state-panel ui-state-${kind} ${className}`.trim()}
      data-state={kind}
      role={role}
      aria-live={role === 'status' ? 'polite' : undefined}
    >
      <span className="ui-state-icon" aria-hidden="true"><Icon size={18} strokeWidth={1.7} /></span>
      <div>
        <h2>{title ?? preset.title}</h2>
        <p>{description ?? preset.description}</p>
        {action && <div className="ui-state-action">{action}</div>}
      </div>
    </section>
  );
}

function FieldHint({ id, hint }: { id: string; hint?: string }) {
  return hint ? <span id={id} className="ui-field-hint">{hint}</span> : null;
}

interface LabeledFieldProps {
  label: string;
  hint?: string;
  id?: string;
}

export function TextField({ label, hint, id, className = '', ...props }: LabeledFieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = `${fieldId}-hint`;
  return (
    <div className={`ui-field ${className}`.trim()}>
      <label htmlFor={fieldId}>{label}</label>
      <input id={fieldId} className="ui-input" aria-describedby={hint ? hintId : undefined} {...props} />
      <FieldHint id={hintId} hint={hint} />
    </div>
  );
}

export function SearchField({ label, hint, id, className = '', ...props }: LabeledFieldProps & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = `${fieldId}-hint`;
  return (
    <div className={`ui-field ${className}`.trim()}>
      <label htmlFor={fieldId}>{label}</label>
      <div className="ui-search-input">
        <SearchIcon size={15} strokeWidth={1.8} aria-hidden="true" />
        <input id={fieldId} type="search" className="ui-input" aria-describedby={hint ? hintId : undefined} {...props} />
      </div>
      <FieldHint id={hintId} hint={hint} />
    </div>
  );
}

export function SelectField({ label, hint, id, className = '', children, ...props }: LabeledFieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = `${fieldId}-hint`;
  return (
    <div className={`ui-field ${className}`.trim()}>
      <label htmlFor={fieldId}>{label}</label>
      <select id={fieldId} className="ui-input ui-select" aria-describedby={hint ? hintId : undefined} {...props}>{children}</select>
      <FieldHint id={hintId} hint={hint} />
    </div>
  );
}

export function TextAreaField({ label, hint, id, className = '', ...props }: LabeledFieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = `${fieldId}-hint`;
  return (
    <div className={`ui-field ${className}`.trim()}>
      <label htmlFor={fieldId}>{label}</label>
      <textarea id={fieldId} className="ui-input ui-textarea" aria-describedby={hint ? hintId : undefined} {...props} />
      <FieldHint id={hintId} hint={hint} />
    </div>
  );
}

export function Modal({ open, title, onClose, children, width = 'moderate' }: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: 'moderate' | 'wide';
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const initialFocus =
      dialog?.querySelector<HTMLElement>('[autofocus]') ??
      dialog?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
      dialog;
    if (dialog && !dialog.contains(document.activeElement)) initialFocus?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter(
        (element) =>
          !element.hasAttribute('disabled') && element.getAttribute('aria-hidden') !== 'true',
      );
      if (focusable.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previouslyFocused && document.contains(previouslyFocused)) previouslyFocused.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div
      className="ui-modal-layer"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        ref={dialogRef}
        className={`ui-modal ui-modal-${width}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="ui-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button className="ui-icon-button" type="button" aria-label="关闭" onClick={onClose}>
            <X size={17} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>
        <div className="ui-modal-body">{children}</div>
      </section>
    </div>
  );
}
