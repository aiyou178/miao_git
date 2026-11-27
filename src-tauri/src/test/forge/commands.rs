use super::*;
#[test]
fn typed_wire_protocol_matches_client_operation_names_and_preserves_opaque_ids() {
    let value: ReviewOperation =
        serde_json::from_value(json!({"operation":"oauth_start","args":{"connectionId":"site"}}))
            .unwrap();
    assert!(matches!(value, ReviewOperation::OauthStart { .. }));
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
