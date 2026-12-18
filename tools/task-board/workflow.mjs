import fs from 'node:fs';
import path from 'node:path';
import { runGit as defaultGit } from './git.mjs';
import {
  assertValidIssueSet,
  parseIssue,
  renderIssueIndex,
  renderNewIssue,
  taskIdentity,
  withCriterion,
  withStatus,
  WorkflowError,
} from './issue.mjs';
import { renderBoard } from './render.mjs';

const ISSUES_DIR = 'issues';
const INDEX_PATH = 'issues/README.md';
const BOARD_PATH = 'board.html';
const MAIN_BRANCH = 'main';

function normPath(value) {
  let resolved = path.resolve(value);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // A missing path can still be compared lexically.
  }
  return resolved.replaceAll('/', path.sep).toLowerCase();
}

function abs(root, relative) {
  return path.join(root, ...relative.split('/'));
}

function gitMessage(result) {
  return [result.stderr, result.stdout, result.error].filter(Boolean).join(' ').trim();
}

function readOptional(root, relative) {
  const filename = abs(root, relative);
  return fs.existsSync(filename) ? fs.readFileSync(filename, 'utf8') : null;
}

function atomicWrite(filename, content) {
  const temp = path.join(path.dirname(filename), `.${path.basename(filename)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(temp, content, 'utf8');
    fs.renameSync(temp, filename);
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
  }
}

export function createWorkflow({ repoRoot, now = () => new Date(), runGit = defaultGit }) {
  const root = path.resolve(repoRoot);

  function git(cwd, args) {
    return runGit(cwd, args);
  }

  function assertPrimaryMain() {
    const gitDir = git(root, ['rev-parse', '--path-format=absolute', '--git-dir']);
    const commonDir = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const branch = git(root, ['branch', '--show-current']);
    if (gitDir.status !== 0 || commonDir.status !== 0 || branch.status !== 0) {
      throw new WorkflowError('NOT_A_REPOSITORY', '看板必须在 Git 仓库的 main 协调工作树中运行');
    }
    if (normPath(gitDir.stdout) !== normPath(commonDir.stdout) || branch.stdout.trim() !== MAIN_BRANCH) {
      throw new WorkflowError('MAIN_ONLY', '看板只能在 main 的主工作树中运行；请回到 main 目录，任务实现请在 feature worktree 中进行');
    }
  }

  function readIssues() {
    const dir = abs(root, ISSUES_DIR);
    const filenames = fs.readdirSync(dir)
      .filter((name) => /^\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name))
      .sort();
    const issues = filenames.map((filename) => parseIssue(fs.readFileSync(path.join(dir, filename), 'utf8'), filename));
    assertValidIssueSet(issues);
    return issues;
  }

  function branches() {
    const result = git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
    if (result.status !== 0) throw new WorkflowError('GIT_ERROR', `无法读取分支：${gitMessage(result)}`);
    return new Set(result.stdout.split(/\r?\n/).filter(Boolean));
  }

  function preflightClean() {
    assertPrimaryMain();
    const status = git(root, ['status', '--porcelain', '--untracked-files=all']);
    if (status.status !== 0) throw new WorkflowError('GIT_ERROR', `无法读取 main 工作区状态：${gitMessage(status)}`);
    if (status.stdout.trim()) {
      throw new WorkflowError('MAIN_DIRTY', 'main 工作区不干净，请先处理这些改动再更新任务状态');
    }
    const head = git(root, ['rev-parse', 'HEAD']);
    if (head.status !== 0) throw new WorkflowError('GIT_ERROR', '无法读取 main HEAD');
    return { preHead: head.stdout.trim() };
  }

  function ensureMainCleanForView() {
    const status = git(root, ['status', '--porcelain', '--untracked-files=all']);
    if (status.status !== 0) return { mainClean: false, reason: '无法读取 main 工作区状态' };
    if (status.stdout.trim()) return { mainClean: false, reason: 'main 工作区不干净，请先处理改动' };
    return { mainClean: true, reason: null };
  }

  function makeView(issues) {
    const { mainClean, reason: cleanReason } = ensureMainCleanForView();
    const branchSet = branches();
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    const tasks = issues.map((issue) => {
      const identity = taskIdentity(issue);
      const worktreePath = path.resolve(abs(root, identity.worktreeRelative));
      const startBlockers = [];
      const completeBlockers = [];
      if (issue.status === 'open') {
        for (const id of issue.blocked_by) {
          const blocker = byId.get(id);
          if (blocker && blocker.status !== 'done') {
            startBlockers.push(`先完成任务 ${String(id).padStart(4, '0')}：${blocker.title}`);
          }
        }
        if (!mainClean) startBlockers.push(cleanReason);
        if (branchSet.has(identity.branch)) startBlockers.push(`分支已存在：${identity.branch}`);
        if (fs.existsSync(worktreePath)) startBlockers.push(`worktree 目录已存在：${identity.worktreeRelative}`);
      }
      if (issue.status === 'in_progress') {
        const unchecked = issue.criteria.filter((criterion) => !criterion.checked).length;
        if (unchecked) completeBlockers.push(`还有 ${unchecked} 条验收项未勾选`);
        if (!fs.existsSync(worktreePath)) completeBlockers.push(`任务 worktree 不存在：${identity.worktreeRelative}`);
        else {
          const actualBranch = git(worktreePath, ['branch', '--show-current']);
          if (actualBranch.status !== 0 || actualBranch.stdout.trim() !== identity.branch) {
            completeBlockers.push(`worktree 当前分支不是 ${identity.branch}`);
          }
          const wtStatus = git(worktreePath, ['status', '--porcelain', '--untracked-files=all']);
          if (wtStatus.status !== 0) completeBlockers.push('无法读取任务 worktree 状态');
          else if (wtStatus.stdout.trim()) completeBlockers.push('任务 worktree 有未提交改动');
        }
        if (!branchSet.has(identity.branch)) completeBlockers.push(`任务分支不存在：${identity.branch}`);
        else {
          const ancestor = git(root, ['merge-base', '--is-ancestor', identity.branch, MAIN_BRANCH]);
          if (ancestor.status !== 0) completeBlockers.push('任务分支尚未合入 main');
        }
        if (!mainClean) completeBlockers.push(cleanReason);
      }
      return {
        ...issue,
        branch: identity.branch,
        worktreeRelative: identity.worktreeRelative,
        worktreePath,
        canStart: issue.status === 'open' && startBlockers.length === 0,
        startBlockers,
        canComplete: issue.status === 'in_progress' && completeBlockers.length === 0,
        completeBlockers,
      };
    });
    return {
      repoRoot: root,
      generatedAt: now().toISOString(),
      mainClean,
      tasks,
    };
  }

  function getView() {
    assertPrimaryMain();
    return makeView(readIssues());
  }

  function rollback(preHead, original, newFiles = []) {
    for (const [relative, content] of Object.entries(original)) {
      if (content === null) {
        fs.rmSync(abs(root, relative), { force: true });
      }
    }
    const reset = git(root, ['reset', '--hard', preHead]);
    if (reset.status !== 0) {
      throw new WorkflowError('ROLLBACK_FAILED', `回滚 main 失败，请手工检查 Git 状态：${gitMessage(reset)}`);
    }
    for (const relative of newFiles) {
      if (!(relative in original)) fs.rmSync(abs(root, relative), { force: true });
    }
  }

  function writeTracker(preHead, original, changes, paths, message, newFiles = []) {
    try {
      for (const [relative, content] of Object.entries(changes)) {
        atomicWrite(abs(root, relative), content);
      }
      const add = git(root, ['add', '--', ...paths]);
      if (add.status !== 0) throw new WorkflowError('GIT_ERROR', `git add 失败：${gitMessage(add)}`);
      const commit = git(root, ['commit', '-q', '-m', message, '--', ...paths]);
      if (commit.status !== 0) throw new WorkflowError('GIT_ERROR', `git commit 失败：${gitMessage(commit)}`);
    } catch (error) {
      rollback(preHead, original, newFiles);
      if (error instanceof WorkflowError) throw error;
      throw new WorkflowError('TRACKER_WRITE_FAILED', `任务状态写入失败：${error.message}`);
    }
  }

  function snapshot(relativePaths) {
    return Object.fromEntries(relativePaths.map((relative) => [relative, readOptional(root, relative)]));
  }

  function issuePath(issue) {
    return `${ISSUES_DIR}/${issue.filename}`;
  }

  function snapshotContents(issues) {
    const view = makeView(issues);
    return {
      view,
      index: renderIssueIndex(issues),
      board: renderBoard(view, { live: false }),
    };
  }

  function createTask(input) {
    const { preHead } = preflightClean();
    const issues = readIssues();
    const created = renderNewIssue(input, issues);
    const newIssue = parseIssue(created.text, created.filename);
    const nextIssues = [...issues, newIssue].sort((a, b) => a.id - b.id);
    assertValidIssueSet(nextIssues);
    const projected = snapshotContents(nextIssues);
    const relative = `${ISSUES_DIR}/${created.filename}`;
    const paths = [relative, INDEX_PATH, BOARD_PATH];
    const original = snapshot(paths);
    writeTracker(preHead, original, {
      [relative]: created.text,
      [INDEX_PATH]: projected.index,
      [BOARD_PATH]: projected.board,
    }, paths, `chore(tasks): add ${created.filename.slice(0, 4)} ${newIssue.title}`, [relative]);
    return getView();
  }

  function cleanupStarted(worktreePath, branch) {
    if (fs.existsSync(worktreePath)) {
      const removed = git(root, ['worktree', 'remove', '--force', worktreePath]);
      if (removed.status !== 0) {
        fs.rmSync(worktreePath, { recursive: true, force: true });
        git(root, ['worktree', 'prune']);
      }
    }
    if (branches().has(branch)) git(root, ['branch', '-D', branch]);
  }

  function startTask(id) {
    const { preHead } = preflightClean();
    const issues = readIssues();
    const issue = issues.find((item) => item.id === Number(id));
    if (!issue) throw new WorkflowError('NOT_FOUND', `任务 ${id} 不存在`);
    if (issue.status !== 'open') {
      throw new WorkflowError('INVALID_STATE', issue.status === 'in_progress' ? '任务已经在进行中' : '任务已经完成');
    }
    const byId = new Map(issues.map((item) => [item.id, item]));
    const blocked = issue.blocked_by.filter((blocker) => byId.get(blocker).status !== 'done');
    if (blocked.length) {
      throw new WorkflowError('BLOCKED', `还不能开始：需先完成任务 ${blocked.map((value) => String(value).padStart(4, '0')).join(', ')}`);
    }
    const identity = taskIdentity(issue);
    if (branches().has(identity.branch)) throw new WorkflowError('BRANCH_EXISTS', `分支已存在：${identity.branch}`);
    const worktreePath = path.resolve(abs(root, identity.worktreeRelative));
    const startsWithGitWorktree = path.dirname(path.dirname(worktreePath));
    if (!normPath(startsWithGitWorktree).endsWith(normPath(path.join(root, '.worktrees')))) {
      throw new WorkflowError('INVALID_WORKTREE', '派生出的 worktree 不在 .worktrees 内');
    }
    if (fs.existsSync(worktreePath)) throw new WorkflowError('WORKTREE_EXISTS', `worktree 目录已存在：${identity.worktreeRelative}`);
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    const add = git(root, ['worktree', 'add', '-b', identity.branch, worktreePath, 'main']);
    if (add.status !== 0) {
      fs.rmSync(worktreePath, { recursive: true, force: true });
      git(root, ['worktree', 'prune']);
      throw new WorkflowError('WORKTREE_CREATE_FAILED', `创建任务 worktree 失败：${gitMessage(add)}`);
    }
    const nextIssues = issues.map((item) => item.id === issue.id
      ? parseIssue(withStatus(item.raw, 'in_progress', now()), item.filename)
      : item);
    const projected = snapshotContents(nextIssues);
    const paths = [issuePath(issue), INDEX_PATH, BOARD_PATH];
    const original = snapshot(paths);
    try {
      writeTracker(preHead, original, {
        [issuePath(issue)]: nextIssues.find((item) => item.id === issue.id).raw,
        [INDEX_PATH]: projected.index,
        [BOARD_PATH]: projected.board,
      }, paths, `chore(tasks): start ${String(issue.id).padStart(4, '0')} ${issue.title}`);
      const fastForward = git(worktreePath, ['merge', '--ff-only', MAIN_BRANCH]);
      if (fastForward.status !== 0) throw new WorkflowError('WORKTREE_CREATE_FAILED', `同步新 worktree 基线失败：${gitMessage(fastForward)}`);
    } catch (error) {
      rollback(preHead, original);
      cleanupStarted(worktreePath, identity.branch);
      if (error instanceof WorkflowError) throw error;
      throw new WorkflowError('WORKTREE_CREATE_FAILED', `开始任务失败：${error.message}`);
    }
    return getView();
  }

  function setCriterion(id, index, checked) {
    const { preHead } = preflightClean();
    const issues = readIssues();
    const issue = issues.find((item) => item.id === Number(id));
    if (!issue) throw new WorkflowError('NOT_FOUND', `任务 ${id} 不存在`);
    const updated = withCriterion(issue.raw, index, checked);
    if (updated === issue.raw) return getView();
    const nextIssues = issues.map((item) => item.id === issue.id ? parseIssue(updated, item.filename) : item);
    const projected = snapshotContents(nextIssues);
    const paths = [issuePath(issue), BOARD_PATH];
    const original = snapshot(paths);
    writeTracker(preHead, original, {
      [issuePath(issue)]: updated,
      [BOARD_PATH]: projected.board,
    }, paths, `chore(tasks): ${checked ? 'check' : 'uncheck'} ${String(issue.id).padStart(4, '0')} criterion ${index + 1}`);
    return getView();
  }

  function completeTask(id) {
    const { preHead } = preflightClean();
    const issues = readIssues();
    const issue = issues.find((item) => item.id === Number(id));
    if (!issue) throw new WorkflowError('NOT_FOUND', `任务 ${id} 不存在`);
    if (issue.status !== 'in_progress') {
      throw new WorkflowError('INVALID_STATE', issue.status === 'done' ? '任务已经完成' : '只有进行中的任务可以完成');
    }
    const unchecked = issue.criteria.filter((criterion) => !criterion.checked).length;
    if (unchecked) throw new WorkflowError('CRITERIA_INCOMPLETE', `还有 ${unchecked} 条验收项未勾选，不能完成`);
    const identity = taskIdentity(issue);
    const worktreePath = path.resolve(abs(root, identity.worktreeRelative));
    if (!fs.existsSync(worktreePath)) throw new WorkflowError('WORKTREE_MISSING', `任务 worktree 不存在：${identity.worktreeRelative}`);
    const actualBranch = git(worktreePath, ['branch', '--show-current']);
    if (actualBranch.status !== 0 || actualBranch.stdout.trim() !== identity.branch) {
      throw new WorkflowError('WORKTREE_BRANCH_MISMATCH', `worktree 当前分支不是 ${identity.branch}`);
    }
    const wtStatus = git(worktreePath, ['status', '--porcelain', '--untracked-files=all']);
    if (wtStatus.status !== 0) throw new WorkflowError('GIT_ERROR', '无法读取任务 worktree 状态');
    if (wtStatus.stdout.trim()) throw new WorkflowError('WORKTREE_DIRTY', '任务 worktree 还有未提交或未跟踪文件，请提交并合入后再完成');
    if (!branches().has(identity.branch)) throw new WorkflowError('NOT_MERGED', `任务分支不存在：${identity.branch}`);
    const ancestor = git(root, ['merge-base', '--is-ancestor', identity.branch, MAIN_BRANCH]);
    if (ancestor.status !== 0) throw new WorkflowError('NOT_MERGED', `任务分支尚未合入 main：${identity.branch}`);
    const nextIssues = issues.map((item) => item.id === issue.id
      ? parseIssue(withStatus(item.raw, 'done', now()), item.filename)
      : item);
    const projected = snapshotContents(nextIssues);
    const paths = [issuePath(issue), INDEX_PATH, BOARD_PATH];
    const original = snapshot(paths);
    writeTracker(preHead, original, {
      [issuePath(issue)]: nextIssues.find((item) => item.id === issue.id).raw,
      [INDEX_PATH]: projected.index,
      [BOARD_PATH]: projected.board,
    }, paths, `chore(tasks): complete ${String(issue.id).padStart(4, '0')} ${issue.title}`);
    return getView();
  }

  function rebuild() {
    const { preHead } = preflightClean();
    const issues = readIssues();
    const projected = snapshotContents(issues);
    const changes = {};
    for (const [relative, content] of [[INDEX_PATH, projected.index], [BOARD_PATH, projected.board]]) {
      if (readOptional(root, relative) !== content) changes[relative] = content;
    }
    const paths = Object.keys(changes);
    if (!paths.length) return { changed: false, view: projected.view };
    const original = snapshot(paths);
    writeTracker(preHead, original, changes, paths, 'chore(board): rebuild task snapshot');
    return { changed: true, view: getView() };
  }

  return { getView, createTask, startTask, setCriterion, completeTask, rebuild };
}
