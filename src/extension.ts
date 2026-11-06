import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitExtension, Repository } from './git/gitApi';
import { EMPTY_SCHEME, registerAdditionsView } from './diff/diffs';
import { GraphPanel, offeredRepos } from './webview/panel';

export function activate(context: vscode.ExtensionContext): void {
  registerAdditionsView(context);
  const log = vscode.window.createOutputChannel('Git Lanes', { log: true });
  context.subscriptions.push(
    log,
    vscode.workspace.registerTextDocumentContentProvider(EMPTY_SCHEME, { provideTextDocumentContent: () => '' }),
    vscode.commands.registerCommand('gitLanes.show', async () => {
      const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
      if (!ext) return void vscode.window.showErrorMessage('Git Lanes needs the built-in Git extension.');
      const api = (ext.isActive ? ext.exports : await ext.activate()).getAPI(1);
      if (api.repositories.length === 0) return void vscode.window.showInformationMessage('No git repository is open.');
      GraphPanel.show(context, api, repoOfActiveEditor(offeredRepos(api)), log);
    }),
  );
}

/** The innermost repo holding the file being edited, if any. */
function repoOfActiveEditor(repos: Repository[]): Repository | undefined {
  const active = vscode.window.activeTextEditor?.document.uri.fsPath;
  if (!active) return undefined;
  return repos
    .filter((r) => active.startsWith(r.rootUri.fsPath + path.sep))
    .sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)[0];
}

export function deactivate(): void {}
