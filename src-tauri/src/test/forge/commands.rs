use super::*;
#[test]
fn progressive_diff_wire_keeps_statistics_pinned_and_catalog_selection_explicit() {
    let value: ReviewOperation = serde_json::from_value(json!({
        "operation":"diff_get",
        "args":{"connectionId":"site","projectId":"owner/repo","mergeRequestIid":"7","metadataOnly":true}
    })).unwrap();
    assert!(matches!(
        value,
        ReviewOperation::DiffGet {
            metadata_only: Some(true),
            ..
        }
    ));
    let value: ReviewOperation = serde_json::from_value(json!({
        "operation":"diff_statistics_get",
        "args":{"connectionId":"site","projectId":"owner/repo","mergeRequestIid":"7",
            "selection":{"mode":"target","ignoreWhitespace":true},
            "refs":{"baseSha":"a".repeat(40),"startSha":"b".repeat(40),"headSha":"c".repeat(40)}}
    }))
    .unwrap();
    match value {
        ReviewOperation::DiffStatisticsGet {
            refs, selection, ..
        } => {
            assert_eq!(refs.head_sha, "c".repeat(40));
            assert!(selection.unwrap().ignore_whitespace);
        }
        _ => panic!("wrong operation"),
    }
}

#[test]
fn typed_wire_protocol_matches_client_operation_names_and_preserves_opaque_ids() {
    let value: ReviewOperation =
        serde_json::from_value(json!({"operation":"oauth_start","args":{"connectionId":"site"}}))
            .unwrap();
    assert!(matches!(value, ReviewOperation::OauthStart { .. }));
    let value: ReviewOperation = serde_json::from_value(json!({
        "operation": "viewed_file_list", "args": {
            "connectionId": "site", "projectId": "owner/repo", "mergeRequestIid": "7",
            "versionId": "comparison", "files": [{"path": "a", "key": "file-v1:blob"}]
        }
    }))
    .unwrap();
    if let ReviewOperation::ViewedFileList { files, .. } = value {
        assert_eq!(files[0].path, "a");
        assert_eq!(files[0].key, "file-v1:blob");
    } else {
        panic!("wrong operation")
    }
    let value:ReviewOperation=serde_json::from_value(json!({"operation":"viewed_file_list","args":{"connectionId":"site","projectId":"owner/repository","mergeRequestIid":"7","versionId":"sha:sha:sha"}})).unwrap();
    if let ReviewOperation::ViewedFileList { project_id, .. } = value {
        assert_eq!(project_id, "owner/repository");
    } else {
        panic!("wrong operation")
    }
    let value:ReviewOperation=serde_json::from_value(json!({"operation":"connection_save","args":{"input":{"forge":"github","displayName":"GitHub","baseUrl":"https://github.com","oauthClientId":"public-client"}}})).unwrap();
    if let ReviewOperation::ConnectionSave { input } = value {
        assert_eq!(input.forge, ForgeKind::Github);
    } else {
        panic!("wrong operation")
    }
}

#[test]
fn chrome_import_wire_exposes_static_support_separately_from_profile_discovery() {
    let picker: ReviewOperation =
        serde_json::from_value(json!({"operation":"chrome_session_select_profile"})).unwrap();
    assert!(matches!(
        picker,
        ReviewOperation::ChromeSessionSelectProfile
    ));
    for (operation, expected) in [
        ("chrome_session_supported", true),
        ("chrome_session_profiles", false),
    ] {
        let value: ReviewOperation =
            serde_json::from_value(json!({"operation":operation})).unwrap();
        assert_eq!(
            matches!(value, ReviewOperation::ChromeSessionSupported),
            expected
        );
        if !expected {
            assert!(matches!(value, ReviewOperation::ChromeSessionProfiles));
        }
    }
    let value: ReviewOperation = serde_json::from_value(json!({
        "operation":"chrome_session_import",
        "args":{"connectionId":"site", "profileId":"Default", "browserConnectionId":"owner", "pageId":"page-2"}
    })).unwrap();
    match value {
        ReviewOperation::ChromeSessionImport {
            connection_id,
            profile_id,
            browser_connection_id,
            page_id,
        } => {
            assert_eq!(connection_id, "site");
            assert_eq!(profile_id, "Default");
            assert_eq!(browser_connection_id.as_deref(), Some("owner"));
            assert_eq!(page_id.as_deref(), Some("page-2"));
        }
        _ => panic!("wrong import operation"),
    }
}

#[test]
fn chrome_profile_catalog_exposes_permission_recovery_as_normal_typed_state() {
    let catalog = super::super::types::ChromeSessionProfiles {
        supported: true,
        profiles: vec![super::super::chrome_session_import::ChromeProfile {
            id: "Default".into(),
            name: "Default".into(),
        }],
        access_required: true,
    };
    assert_eq!(
        serde_json::to_value(catalog).unwrap(),
        json!({
            "supported":true,
            "profiles":[{"id":"Default","name":"Default"}],
            "accessRequired":true
        })
    );
}
