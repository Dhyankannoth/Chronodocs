import type { components } from "./schema";

type Schemas = components["schemas"];

export type UserProfile = Schemas["UserProfileResponse"];

export type ProjectListItem = Schemas["ProjectListItem"];
export type ProjectOut = Schemas["ProjectOut"];
export type ProjectCreate = Schemas["ProjectCreate"];
export type ProjectUpdate = Schemas["ProjectUpdate"];
export type ProjectRole = ProjectOut["role"];
export type RepoInspectRequest = Schemas["RepoInspectRequest"];
export type RepoDocFileOut = Schemas["RepoDocFileOut"];
export type RepoInspectOut = Schemas["RepoInspectOut"];

export type CollaboratorOut = Schemas["CollaboratorOut"];
export type CollaboratorRoleUpdate = Schemas["CollaboratorRoleUpdate"];
export type OwnershipTransferRequest = Schemas["OwnershipTransferRequest"];

export type DocumentListItem = Schemas["DocumentListItem"];
export type DocumentOut = Schemas["DocumentOut"];
export type DocumentCreate = Schemas["DocumentCreate"];
export type DocumentUpdate = Schemas["DocumentUpdate"];
export type DocumentWithSectionsOut = Schemas["DocumentWithSectionsOut"];

export type SectionOut = Schemas["SectionOut"];
export type SectionCreate = Schemas["SectionCreate"];
export type SectionUpdate = Schemas["SectionUpdate"];
export type SyncMode = SectionOut["sync_mode"];

export type RevisionOut = Schemas["RevisionOut"];
export type RevisionSource = RevisionOut["source"];

export type PendingUpdateOut = Schemas["PendingUpdateOut"];
export type PendingUpdateStatus = PendingUpdateOut["status"];

export type SearchHitOut = Schemas["SearchHitOut"];
export type ReindexAcceptedOut = Schemas["ReindexAcceptedOut"];

export type GenerationAcceptedOut = Schemas["GenerationAcceptedOut"];
export type GenerationJobOut = Schemas["GenerationJobOut"];

export type WebhookSecretOut = Schemas["WebhookSecretOut"];

export type UsageActionGroup = "full_gen" | "section_regen" | "webhook_sync";
export type UsageBreakdownItemOut = Schemas["UsageBreakdownItemOut"];
export type ProjectUsageOut = Schemas["ProjectUsageOut"];
export type ActionUsageOut = Schemas["ActionUsageOut"];
export type DailyUsagePointOut = Schemas["DailyUsagePointOut"];
export type UsageRecommendationOut = Schemas["UsageRecommendationOut"];
export type UsageSummaryOut = Schemas["UsageSummaryOut"];
export type UsageActivityItemOut = Schemas["UsageActivityItemOut"];
export type UsageActivityPageOut = Schemas["UsageActivityPageOut"];

export type OAuthProviderName = "github" | "google";

export interface ConflictDetail {
  message: string;
  current_version: number;
  current_content: string;
}
