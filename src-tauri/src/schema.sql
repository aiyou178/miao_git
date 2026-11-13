CREATE TABLE app_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT current_timestamp);
CREATE TABLE gitlab_connections (
              id VARCHAR PRIMARY KEY,
              display_name VARCHAR NOT NULL,
              base_url VARCHAR NOT NULL,
              api_base_url VARCHAR NOT NULL,
              normalized_origin VARCHAR NOT NULL,
              remote_user_id BIGINT,
              remote_username VARCHAR,
              server_version VARCHAR,
              auth_state VARCHAR NOT NULL DEFAULT 'unverified',
              capability_state JSON NOT NULL DEFAULT '{}',
              enabled BOOLEAN NOT NULL DEFAULT true,
              notification_activation_state VARCHAR NOT NULL DEFAULT 'inactive',
              last_tested_at TIMESTAMP,
              last_success_at TIMESTAMP,
              last_error_code VARCHAR,
              created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp
);
CREATE TABLE gitlab_projects (
              connection_id VARCHAR NOT NULL,
              project_id BIGINT NOT NULL,
              path_with_namespace VARCHAR NOT NULL,
              name VARCHAR NOT NULL,
              web_url VARCHAR NOT NULL,
              http_repository_url VARCHAR,
              default_branch VARCHAR,
              visibility VARCHAR,
              archived BOOLEAN NOT NULL DEFAULT false,
              last_refreshed_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              PRIMARY KEY(connection_id, project_id)
);
CREATE TABLE gitlab_watch_rules (
              id VARCHAR PRIMARY KEY,
              connection_id VARCHAR NOT NULL,
              scope_kind VARCHAR NOT NULL,
              remote_scope_id BIGINT,
              scope_label VARCHAR,
              include_subgroups BOOLEAN NOT NULL DEFAULT true,
              filter_json JSON NOT NULL DEFAULT '{}',
              enabled BOOLEAN NOT NULL DEFAULT true,
              baseline_state VARCHAR NOT NULL DEFAULT 'pending',
              baseline_at TIMESTAMP,
              created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp
);
CREATE TABLE gitlab_poll_cursors (
              watch_rule_id VARCHAR PRIMARY KEY,
              updated_watermark TIMESTAMP,
              last_attempt_at TIMESTAMP,
              last_success_at TIMESTAMP,
              next_allowed_at TIMESTAMP,
              consecutive_failures INTEGER NOT NULL DEFAULT 0,
              last_error_code VARCHAR
);
CREATE TABLE gitlab_notification_preferences (
              id VARCHAR PRIMARY KEY,
              native_enabled BOOLEAN NOT NULL DEFAULT true,
              show_private_details BOOLEAN NOT NULL DEFAULT false,
              suppress_while_focused BOOLEAN NOT NULL DEFAULT true,
              poll_interval_seconds INTEGER NOT NULL DEFAULT 120,
              updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp
);
CREATE TABLE gitlab_merge_requests (
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              iid BIGINT NOT NULL,
              remote_id BIGINT NOT NULL,
              project_path VARCHAR NOT NULL,
              source_project_id BIGINT,
              title VARCHAR NOT NULL,
              description VARCHAR,
              state VARCHAR NOT NULL,
              draft BOOLEAN NOT NULL DEFAULT false,
              source_branch VARCHAR NOT NULL,
              target_branch VARCHAR NOT NULL,
              author_json JSON NOT NULL DEFAULT '{}',
              assignees_json JSON NOT NULL DEFAULT '[]',
              reviewers_json JSON NOT NULL DEFAULT '[]',
              labels_json JSON NOT NULL DEFAULT '[]',
              pipeline_summary_json JSON,
              detailed_merge_status VARCHAR,
              user_notes_count INTEGER NOT NULL DEFAULT 0,
              web_url VARCHAR NOT NULL,
              base_sha VARCHAR,
              start_sha VARCHAR,
              head_sha VARCHAR,
              created_at TIMESTAMP NOT NULL,
              updated_at TIMESTAMP NOT NULL,
              last_refreshed_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              remote_cache_state VARCHAR NOT NULL DEFAULT 'complete',
              auto_merge_enabled BOOLEAN DEFAULT false,
              has_conflicts BOOLEAN DEFAULT false,
              blocking_discussions_resolved BOOLEAN DEFAULT true,
              discussion_locked BOOLEAN DEFAULT false,
              subscribed BOOLEAN DEFAULT false,
              squash BOOLEAN DEFAULT false,
              remove_source_branch BOOLEAN DEFAULT false,
              milestone_json JSON,
              participants_json JSON DEFAULT '[]',
              merge_user_json JSON,
              merged_at TIMESTAMP,
              closed_at TIMESTAMP,
              merge_after TIMESTAMP,
              merge_time TIMESTAMP,
              changes_count VARCHAR,
              sha VARCHAR,
              parity_metadata_json JSON DEFAULT '{}',
              PRIMARY KEY(connection_id, target_project_id, iid)
);
CREATE TABLE gitlab_mr_versions (
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              version_id BIGINT NOT NULL,
              base_sha VARCHAR NOT NULL,
              start_sha VARCHAR NOT NULL,
              head_sha VARCHAR NOT NULL,
              source_kind VARCHAR NOT NULL,
              completeness VARCHAR NOT NULL,
              observed_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              created_at TIMESTAMP,
              state VARCHAR,
              real_size VARCHAR,
              patch_id_sha VARCHAR,
              commit_count BIGINT,
              PRIMARY KEY(connection_id, target_project_id, merge_request_iid, version_id)
);
CREATE TABLE gitlab_diff_files (
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              version_id BIGINT NOT NULL,
              base_sha VARCHAR NOT NULL,
              start_sha VARCHAR NOT NULL,
              head_sha VARCHAR NOT NULL,
              ordinal INTEGER NOT NULL,
              old_path VARCHAR NOT NULL,
              new_path VARCHAR NOT NULL,
              change_kind VARCHAR NOT NULL,
              additions INTEGER,
              deletions INTEGER,
              is_binary BOOLEAN NOT NULL DEFAULT false,
              generated BOOLEAN NOT NULL DEFAULT false,
              too_large BOOLEAN NOT NULL DEFAULT false,
              cache_state VARCHAR NOT NULL,
              PRIMARY KEY(connection_id, target_project_id, merge_request_iid, version_id, ordinal)
);
CREATE TABLE gitlab_discussions (
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              discussion_id VARCHAR NOT NULL,
              individual_note BOOLEAN NOT NULL DEFAULT false,
              resolved BOOLEAN,
              notes_json JSON NOT NULL DEFAULT '[]',
              remote_updated_at TIMESTAMP,
              last_refreshed_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              active BOOLEAN NOT NULL DEFAULT true,
              PRIMARY KEY(connection_id, target_project_id, merge_request_iid, discussion_id)
);
CREATE TABLE gitlab_notes (
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              discussion_id VARCHAR,
              note_id BIGINT NOT NULL,
              author_json JSON NOT NULL DEFAULT '{}',
              body_markdown VARCHAR NOT NULL,
              system BOOLEAN NOT NULL DEFAULT false,
              resolvable BOOLEAN NOT NULL DEFAULT false,
              resolved BOOLEAN,
              position_json JSON,
              created_at TIMESTAMP NOT NULL,
              updated_at TIMESTAMP NOT NULL,
              PRIMARY KEY(connection_id, target_project_id, merge_request_iid, note_id)
);
CREATE TABLE gitlab_comment_outbox (
              id VARCHAR PRIMARY KEY,
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              parent_discussion_id VARCHAR,
              body_markdown VARCHAR NOT NULL,
              position_json JSON,
              expected_base_sha VARCHAR,
              expected_start_sha VARCHAR,
              expected_head_sha VARCHAR,
              content_digest VARCHAR NOT NULL,
              marker_version INTEGER NOT NULL DEFAULT 1,
              origin_kind VARCHAR NOT NULL DEFAULT 'ui',
              state VARCHAR NOT NULL,
              attempt_count INTEGER NOT NULL DEFAULT 0,
              remote_discussion_id VARCHAR,
              remote_note_id BIGINT,
              last_error_code VARCHAR,
              next_attempt_at TIMESTAMP,
              created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              UNIQUE(connection_id, target_project_id, merge_request_iid, content_digest)
);
CREATE TABLE gitlab_notifications (
              id VARCHAR PRIMARY KEY,
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              event_kind VARCHAR NOT NULL,
              event_fingerprint VARCHAR NOT NULL,
              remote_created_at TIMESTAMP NOT NULL,
              seen_at TIMESTAMP,
              notified_at TIMESTAMP,
              created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              UNIQUE(connection_id, target_project_id, merge_request_iid, event_kind, event_fingerprint)
);
CREATE TABLE gitlab_notification_rule_matches (
              notification_id VARCHAR NOT NULL,
              watch_rule_id VARCHAR NOT NULL,
              PRIMARY KEY(notification_id, watch_rule_id)
);
CREATE TABLE gitlab_mr_read_state (
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              first_seen_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              first_seen_kind VARCHAR NOT NULL,
              read_at TIMESTAMP,
              updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              last_remote_updated_at TEXT,
              last_user_notes_count BIGINT,
              PRIMARY KEY(connection_id, target_project_id, merge_request_iid)
);
CREATE TABLE gitlab_audit_events (
              id VARCHAR PRIMARY KEY,
              connection_id VARCHAR,
              target_project_id BIGINT,
              merge_request_iid BIGINT,
              action VARCHAR NOT NULL,
              result_code VARCHAR NOT NULL,
              detail_digest VARCHAR,
              created_at TIMESTAMP NOT NULL DEFAULT current_timestamp
);
CREATE TABLE gitlab_endpoint_capabilities (
              connection_id VARCHAR NOT NULL,
              capability VARCHAR NOT NULL,
              state VARCHAR NOT NULL,
              detail VARCHAR,
              observed_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              expires_at TIMESTAMP,
              PRIMARY KEY(connection_id, capability)
);
CREATE TABLE gitlab_mr_viewed_files (
              connection_id VARCHAR NOT NULL,
              target_project_id BIGINT NOT NULL,
              merge_request_iid BIGINT NOT NULL,
              version_id VARCHAR NOT NULL,
              path VARCHAR NOT NULL,
              viewed BOOLEAN NOT NULL DEFAULT true,
              updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
              PRIMARY KEY(connection_id,target_project_id,merge_request_iid,version_id,path)
);
INSERT INTO gitlab_notification_preferences(id) VALUES ('default');
CREATE INDEX gitlab_mr_updated_idx ON gitlab_merge_requests(connection_id, updated_at);
CREATE INDEX gitlab_outbox_state_idx ON gitlab_comment_outbox(state);
