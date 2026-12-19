import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  Button,
  Modal,
  PageHeader,
  SearchField,
  SelectField,
  StatePanel,
  StatusBadge,
  TextAreaField,
  TextField,
  type StateKind,
} from './ui';

describe('shared UI states', () => {
  it.each([
    ['loading', '正在加载'],
    ['empty', '暂无数据'],
    ['error', '加载失败'],
    ['unavailable', '尚未接入'],
    ['permission-denied', '权限不足'],
  ] as [StateKind, string][])('renders the %s state with text and proper announcement semantics', (kind, title) => {
    const { container } = render(<StatePanel kind={kind} description="这是状态说明。" />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText('这是状态说明。')).toBeTruthy();
    const panel = container.querySelector(`[data-state="${kind}"]`);
    expect(panel).toBeTruthy();
    expect(panel?.getAttribute('role')).toBe(kind === 'loading' || kind === 'empty' || kind === 'unavailable' ? 'status' : 'alert');
  });

  it('allows a caller to supply a title and an action', () => {
    render(<StatePanel kind="error" title="数据库不可用" description="无法打开文件" action={<Button>重试</Button>} />);
    expect(screen.getByText('数据库不可用')).toBeTruthy();
    expect(screen.getByText('无法打开文件')).toBeTruthy();
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });
});

describe('shared primitives', () => {
  it('renders button, badge and page heading without introducing visual-only status', () => {
    const onClick = vi.fn();
    render(
      <div>
        <PageHeader eyebrow="TEST" title="页面标题" description="简短说明" />
        <StatusBadge tone="success">READY</StatusBadge>
        <Button onClick={onClick}>执行动作</Button>
      </div>,
    );
    expect(screen.getByRole('heading', { level: 1, name: '页面标题' })).toBeTruthy();
    expect(screen.getByText('TEST')).toBeTruthy();
    expect(screen.getByText('READY')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '执行动作' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('supports disabled buttons and exposes a search, select and textarea with labels', () => {
    function Fields() {
      const [query, setQuery] = useState('');
      const [kind, setKind] = useState('all');
      const [note, setNote] = useState('');
      return (
        <>
          <SearchField label="搜索任务" value={query} onChange={(event) => setQuery(event.target.value)} />
          <SelectField label="类型" value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="all">全部类型</option>
            <option value="task">Task</option>
          </SelectField>
          <TextAreaField label="备注" value={note} onChange={(event) => setNote(event.target.value)} />
          <TextField label="标题" value={query} onChange={(event) => setQuery(event.target.value)} />
          <Button disabled>不可用</Button>
        </>
      );
    }
    render(<Fields />);
    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: '0037' } });
    expect((screen.getByLabelText('搜索任务') as HTMLInputElement).value).toBe('0037');
    fireEvent.change(screen.getByLabelText('类型'), { target: { value: 'task' } });
    expect((screen.getByLabelText('类型') as HTMLSelectElement).value).toBe('task');
    fireEvent.change(screen.getByLabelText('备注'), { target: { value: '测试' } });
    expect((screen.getByLabelText('备注') as HTMLTextAreaElement).value).toBe('测试');
    expect((screen.getByLabelText('标题') as HTMLInputElement).value).toBe('0037');
    expect((screen.getByRole('button', { name: '不可用' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens and closes a shared modal with an accessible name and Escape', () => {
    function Overlay() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>打开</Button>
          <Modal open={open} title="示例对话框" onClose={() => setOpen(false)}>
            <p>模态内容</p>
          </Modal>
        </>
      );
    }
    render(<Overlay />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    expect(screen.getByRole('dialog', { name: '示例对话框' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves focus into the modal, keeps Tab inside it and restores focus to the opener on close', async () => {
    function Overlay() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>打开设置</Button>
          <Modal open={open} title="焦点测试" onClose={() => setOpen(false)}>
            <Button onClick={() => setOpen(false)}>完成</Button>
          </Modal>
        </>
      );
    }
    render(<Overlay />);
    const opener = screen.getByRole('button', { name: '打开设置' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: '焦点测试' });
    const closeButton = within(dialog).getByRole('button', { name: '关闭' });
    const doneButton = within(dialog).getByRole('button', { name: '完成' });
    await waitFor(() => expect(document.activeElement).toBe(closeButton));
    doneButton.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeButton);
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(doneButton);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
