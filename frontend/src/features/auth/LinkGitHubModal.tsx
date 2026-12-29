import { GitBranch, Link2 } from "lucide-react";
import { getOAuthLinkUrl } from "../../api/client";
import { Button, DS_CARD_INSET, Modal } from "../../components/ui";
import {
  savePendingGitHubIntent,
  type PendingGitHubIntent,
} from "./githubLinkIntent";

export interface LinkGitHubModalProps {
  open: boolean;
  repoUrl?: string;
  defaultBranch?: string;
  projectName?: string;
  nextPath: string;
  intent: PendingGitHubIntent;
  actionSummary?: string;
  onClose: () => void;
  onRedirect?: (url: string) => void;
}

export function LinkGitHubModal({
  open,
  repoUrl,
  defaultBranch,
  projectName,
  nextPath,
  intent,
  actionSummary = "Chronodoc will inspect the repository and continue automatically once your GitHub account is linked.",
  onClose,
  onRedirect,
}: LinkGitHubModalProps) {
  function handleConfirm() {
    savePendingGitHubIntent(intent);
    const linkUrl = getOAuthLinkUrl("github", nextPath);
    if (onRedirect) {
      onRedirect(linkUrl);
    } else {
      window.location.assign(linkUrl);
    }
  }

  return (
    <Modal
      open={open}
      title="Link your GitHub account"
      description="GitHub access is required to verify repository ownership and check for existing documentation."
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className={`${DS_CARD_INSET} px-3.5 py-3 text-[13px] text-ink-body`}>
          {projectName && (
            <p className="font-medium text-ink-display">{projectName}</p>
          )}
          {repoUrl && (
            <p className="mt-1 break-all font-mono text-xs text-ink-secondary">
              {repoUrl}
            </p>
          )}
          {defaultBranch && (
            <p className="mt-1.5 inline-flex items-center gap-1 font-mono text-xs text-ink-muted">
              <GitBranch className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              {defaultBranch}
            </p>
          )}
          <p className="mt-2 text-xs text-ink-secondary">{actionSummary}</p>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleConfirm}>
            <Link2 className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Link GitHub and continue</span>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
