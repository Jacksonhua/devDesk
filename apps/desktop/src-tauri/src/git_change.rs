//! Git checkout / coarse working-tree change evidence (ADR-0022).
//!
//! These two event kinds only describe a net difference between two immediately
//! consecutive complete observations of the same ProjectPath. They never carry a strict
//! occurrence time, file names, contents, diff or raw command output. Durable baselines and
//! their monotonic transition sequence live in `project_path_git_change_baselines` and are
//! written by the Git refresh transaction in `sources.rs`.

use serde::Serialize;

use crate::domain::{GitSnapshot, ObservedHead, WorkingTreeStatus};

pub const GIT_CHECKOUT_CHANGED_EVENT_TYPE: &str = "GIT_CHECKOUT_CHANGED";
pub const GIT_WORKTREE_CHANGED_EVENT_TYPE: &str = "GIT_WORKTREE_CHANGED";
pub const GIT_CHECKOUT_CHANGED_TITLE: &str = "当前检出变化";
pub const GIT_WORKTREE_CHANGED_TITLE: &str = "工作区变化";

/// Checkout identity used only for net-change comparison. OID and `unborn` are deliberately
/// absent: a same-name OID update or unborn→born transition is not a checkout change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CheckoutIdentity {
    Branch { name: String },
    Detached,
}

impl CheckoutIdentity {
    pub fn branch(name: impl Into<String>) -> Self {
        Self::Branch { name: name.into() }
    }

    pub fn from_head(head: &ObservedHead) -> Self {
        match head {
            ObservedHead::Branch { name, .. } => Self::Branch { name: name.clone() },
            ObservedHead::Detached { .. } => Self::Detached,
        }
    }

    pub fn db_parts(&self) -> (&'static str, Option<&str>) {
        match self {
            Self::Branch { name } => ("BRANCH", Some(name.as_str())),
            Self::Detached => ("DETACHED", None),
        }
    }

    pub fn from_db(kind: &str, name: Option<&str>) -> Option<Self> {
        match kind {
            "BRANCH" => name
                .filter(|name| !name.is_empty())
                .map(|name| Self::Branch {
                    name: name.to_string(),
                }),
            "DETACHED" => Some(Self::Detached),
            _ => None,
        }
    }
}

/// Coarse working-tree class. Individual counts and staged/modified/untracked distribution
/// are never events and are never stored in the baseline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum WorktreeClass {
    Clean,
    Changes,
    Conflicted,
}

impl WorktreeClass {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Clean => "CLEAN",
            Self::Changes => "CHANGES",
            Self::Conflicted => "CONFLICTED",
        }
    }

    pub fn from_db(value: &str) -> Option<Self> {
        match value {
            "CLEAN" => Some(Self::Clean),
            "CHANGES" => Some(Self::Changes),
            "CONFLICTED" => Some(Self::Conflicted),
            _ => None,
        }
    }
}

/// Coarse evidence derived from one validated `GitSnapshot`. Only constructed when both
/// checkout identity and working-tree evidence are internally consistent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitChangeObservation {
    pub checkout: CheckoutIdentity,
    pub worktree: WorktreeClass,
}

impl GitChangeObservation {
    /// Returns `None` when the validated-looking working-tree counts contradict `clean`.
    /// Callers must treat that as unusable evidence: invalidate the comparable baseline and
    /// never emit a transition.
    pub fn from_snapshot(snapshot: &GitSnapshot) -> Option<Self> {
        Some(Self {
            checkout: CheckoutIdentity::from_head(&snapshot.head),
            worktree: classify_working_tree(&snapshot.working_tree)?,
        })
    }
}

/// `conflicted > 0` is CONFLICTED; otherwise `clean == true` with all counts zero is CLEAN;
/// otherwise CHANGES. `clean` disagreeing with the counts is incomplete/inconsistent
/// evidence, not a class transition.
pub fn classify_working_tree(status: &WorkingTreeStatus) -> Option<WorktreeClass> {
    let total = status.staged as u64
        + status.modified as u64
        + status.untracked as u64
        + status.conflicted as u64;
    if status.clean != (total == 0) {
        return None;
    }
    if status.conflicted > 0 {
        Some(WorktreeClass::Conflicted)
    } else if status.clean {
        Some(WorktreeClass::Clean)
    } else {
        Some(WorktreeClass::Changes)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitChangeBaseline {
    pub project_id: String,
    pub project_path_id: String,
    pub valid: bool,
    pub checkout: Option<CheckoutIdentity>,
    pub worktree: Option<WorktreeClass>,
    pub transition_sequence: i64,
    pub generation: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlannedGitChangeEvent {
    pub event_type: &'static str,
    pub title: &'static str,
    pub payload_json: String,
    pub dedupe_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitChangePlan {
    /// True only when a valid, comparable baseline existed and the observation was complete.
    pub comparable: bool,
    pub changed: bool,
    pub next_transition_sequence: i64,
    pub events: Vec<PlannedGitChangeEvent>,
}

/// Pure transition planner. The baseline is the one observed before the read-only collection;
/// the database re-checks its generation inside the write transaction before this plan is
/// applied. Both kinds are ordered checkout first, then worktree, and share one transition
/// sequence for the observation that confirmed them.
pub(crate) fn plan_change(
    baseline: Option<&GitChangeBaseline>,
    observation: &GitChangeObservation,
    project_id: &str,
    project_path_id: &str,
) -> GitChangePlan {
    let sequence = baseline.map(|row| row.transition_sequence).unwrap_or(0);
    let Some(baseline) = baseline else {
        return GitChangePlan {
            comparable: false,
            changed: false,
            next_transition_sequence: 0,
            events: Vec::new(),
        };
    };
    if !baseline.valid {
        return GitChangePlan {
            comparable: false,
            changed: false,
            next_transition_sequence: sequence,
            events: Vec::new(),
        };
    }
    let (Some(previous_checkout), Some(previous_worktree)) =
        (&baseline.checkout, baseline.worktree)
    else {
        return GitChangePlan {
            comparable: false,
            changed: false,
            next_transition_sequence: sequence,
            events: Vec::new(),
        };
    };

    let mut events = Vec::new();
    if previous_checkout != &observation.checkout {
        events.push(PlannedGitChangeEvent {
            event_type: GIT_CHECKOUT_CHANGED_EVENT_TYPE,
            title: GIT_CHECKOUT_CHANGED_TITLE,
            payload_json: serde_json::json!({
                "kind": "checkout",
                "from": previous_checkout,
                "to": observation.checkout,
            })
            .to_string(),
            dedupe_key: String::new(),
        });
    }
    if previous_worktree != observation.worktree {
        events.push(PlannedGitChangeEvent {
            event_type: GIT_WORKTREE_CHANGED_EVENT_TYPE,
            title: GIT_WORKTREE_CHANGED_TITLE,
            payload_json: serde_json::json!({
                "kind": "worktree",
                "from": previous_worktree.as_db_str(),
                "to": observation.worktree.as_db_str(),
            })
            .to_string(),
            dedupe_key: String::new(),
        });
    }
    let changed = !events.is_empty();
    let next_transition_sequence = if changed { sequence + 1 } else { sequence };
    for event in &mut events {
        event.dedupe_key = format!(
            "git_change:{project_id}:{project_path_id}:{next_transition_sequence}:{}",
            event.event_type
        );
    }
    GitChangePlan {
        comparable: true,
        changed,
        next_transition_sequence,
        events,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{RecentCommit, WorkingTreeStatus};

    fn snapshot(head: ObservedHead, working_tree: WorkingTreeStatus) -> GitSnapshot {
        GitSnapshot {
            head,
            working_tree,
            recent_commit: None::<RecentCommit>,
            remotes: Vec::new(),
            observed_at: 1,
        }
    }

    fn status(
        clean: bool,
        staged: u32,
        modified: u32,
        untracked: u32,
        conflicted: u32,
    ) -> WorkingTreeStatus {
        WorkingTreeStatus {
            clean,
            staged,
            modified,
            untracked,
            conflicted,
        }
    }

    fn baseline(checkout: CheckoutIdentity, worktree: WorktreeClass) -> GitChangeBaseline {
        GitChangeBaseline {
            project_id: "p".into(),
            project_path_id: "path".into(),
            valid: true,
            checkout: Some(checkout),
            worktree: Some(worktree),
            transition_sequence: 0,
            generation: 1,
        }
    }

    fn observe(checkout: CheckoutIdentity, worktree: WorktreeClass) -> GitChangeObservation {
        GitChangeObservation { checkout, worktree }
    }

    #[test]
    fn checkout_identity_ignores_oid_and_unborn() {
        let a = CheckoutIdentity::from_head(&ObservedHead::Branch {
            name: "main".into(),
            unborn: false,
            oid: Some("a".repeat(40)),
        });
        let b = CheckoutIdentity::from_head(&ObservedHead::Branch {
            name: "main".into(),
            unborn: true,
            oid: None,
        });
        assert_eq!(a, b);
        let detached_a = CheckoutIdentity::from_head(&ObservedHead::Detached {
            oid: "a".repeat(40),
        });
        let detached_b = CheckoutIdentity::from_head(&ObservedHead::Detached {
            oid: "b".repeat(40),
        });
        assert_eq!(detached_a, detached_b);
        assert_ne!(a, detached_a);
        assert_ne!(a, CheckoutIdentity::branch("other"));
        assert_eq!(
            CheckoutIdentity::branch("other").db_parts(),
            ("BRANCH", Some("other"))
        );
        assert_eq!(CheckoutIdentity::Detached.db_parts(), ("DETACHED", None));
    }

    #[test]
    fn working_tree_classification_is_coarse_and_rejects_inconsistent_evidence() {
        assert_eq!(
            classify_working_tree(&status(true, 0, 0, 0, 0)),
            Some(WorktreeClass::Clean)
        );
        assert_eq!(
            classify_working_tree(&status(false, 0, 1, 0, 0)),
            Some(WorktreeClass::Changes)
        );
        assert_eq!(
            classify_working_tree(&status(false, 2, 0, 3, 0)),
            Some(WorktreeClass::Changes)
        );
        assert_eq!(
            classify_working_tree(&status(false, 0, 0, 0, 1)),
            Some(WorktreeClass::Conflicted)
        );
        assert_eq!(
            classify_working_tree(&status(false, 2, 0, 0, 1)),
            Some(WorktreeClass::Conflicted)
        );
        assert_eq!(classify_working_tree(&status(true, 1, 0, 0, 0)), None);
        assert_eq!(classify_working_tree(&status(true, 0, 0, 0, 1)), None);
        assert_eq!(classify_working_tree(&status(false, 0, 0, 0, 0)), None);
    }

    #[test]
    fn transition_matrix_and_dedupe_instance_keys() {
        let main = CheckoutIdentity::branch("main");
        let feature = CheckoutIdentity::branch("feature/x");
        let detached = CheckoutIdentity::Detached;
        let clean = WorktreeClass::Clean;
        let changes = WorktreeClass::Changes;
        let conflicted = WorktreeClass::Conflicted;

        // Unchanged states and counts-only differences emit nothing.
        for observation in [
            observe(main.clone(), clean),
            observe(feature.clone(), clean),
            observe(detached.clone(), clean),
        ] {
            let plan = plan_change(
                Some(&baseline(observation.checkout.clone(), clean)),
                &observation,
                "p",
                "path",
            );
            assert!(plan.events.is_empty());
            assert_eq!(plan.next_transition_sequence, 0);
        }
        // Branch↔branch, branch↔detached emit; same-name OID/unborn is not represented.
        for (from, to) in [
            (main.clone(), feature.clone()),
            (feature.clone(), detached.clone()),
            (detached.clone(), main.clone()),
        ] {
            let plan = plan_change(
                Some(&baseline(from, clean)),
                &observe(to, clean),
                "p",
                "path",
            );
            assert_eq!(plan.events.len(), 1);
            assert_eq!(plan.events[0].event_type, GIT_CHECKOUT_CHANGED_EVENT_TYPE);
            assert_eq!(plan.next_transition_sequence, 1);
        }
        // Same checkout with a worktree class transition emits exactly one worktree event.
        for (from, to) in [
            (clean, changes),
            (changes, clean),
            (changes, conflicted),
            (conflicted, changes),
            (clean, conflicted),
            (conflicted, clean),
        ] {
            let plan = plan_change(
                Some(&baseline(main.clone(), from)),
                &observe(main.clone(), to),
                "p",
                "path",
            );
            assert_eq!(plan.events.len(), 1);
            assert_eq!(plan.events[0].event_type, GIT_WORKTREE_CHANGED_EVENT_TYPE);
            assert_eq!(plan.next_transition_sequence, 1);
        }
        // Both transition kinds in one observation: checkout first, worktree second.
        let plan = plan_change(
            Some(&baseline(main.clone(), clean)),
            &observe(feature.clone(), changes),
            "p",
            "path",
        );
        assert_eq!(plan.events.len(), 2);
        assert_eq!(plan.events[0].event_type, GIT_CHECKOUT_CHANGED_EVENT_TYPE);
        assert_eq!(plan.events[1].event_type, GIT_WORKTREE_CHANGED_EVENT_TYPE);
        assert_eq!(
            plan.events[0].dedupe_key,
            "git_change:p:path:1:GIT_CHECKOUT_CHANGED"
        );
        assert_eq!(
            plan.events[1].dedupe_key,
            "git_change:p:path:1:GIT_WORKTREE_CHANGED"
        );
        assert!(plan.events[0]
            .payload_json
            .contains("\"from\":{\"kind\":\"branch\",\"name\":\"main\"}"));
        assert!(!plan.events[0].payload_json.contains("oid"));
        // Sequence is the dedupe instance: A→B→A→B produces new keys each B transition.
        let mut row = baseline(main.clone(), clean);
        row.transition_sequence = 1;
        let plan = plan_change(Some(&row), &observe(feature.clone(), clean), "p", "path");
        assert_eq!(
            plan.events[0].dedupe_key,
            "git_change:p:path:2:GIT_CHECKOUT_CHANGED"
        );
        // Missing or invalid baseline never emits and keeps the sequence.
        assert!(plan_change(None, &observe(feature, clean), "p", "path")
            .events
            .is_empty());
        let mut invalid = baseline(detached, clean);
        invalid.valid = false;
        invalid.transition_sequence = 7;
        let plan = plan_change(Some(&invalid), &observe(main, changes), "p", "path");
        assert!(!plan.comparable);
        assert!(plan.events.is_empty());
        assert_eq!(plan.next_transition_sequence, 7);
    }

    #[test]
    fn observation_from_snapshot_rejects_inconsistent_working_tree() {
        let good = snapshot(
            ObservedHead::Branch {
                name: "main".into(),
                unborn: true,
                oid: None,
            },
            status(true, 0, 0, 0, 0),
        );
        assert!(GitChangeObservation::from_snapshot(&good).is_some());
        let bad = snapshot(
            ObservedHead::Detached {
                oid: "a".repeat(40),
            },
            status(true, 1, 0, 0, 0),
        );
        assert!(GitChangeObservation::from_snapshot(&bad).is_none());
    }
}
