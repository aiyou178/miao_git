use super::*;

#[test]
fn diagnostic_log_stays_bounded_and_contains_only_supplied_metrics() {
    let directory = tempfile::tempdir().unwrap();
    for _ in 0..2000 {
        record(
            directory.path(),
            serde_json::json!({
                "stage":"review_ready", "remoteMs":120, "gitMs":20, "filesMs":3,
                "totalMs":143, "files":700,
            }),
        );
    }
    let path = directory.path().join("miaogit-diffs-v1/timings.jsonl");
    assert!(std::fs::metadata(&path).unwrap().len() <= MAX_BYTES);
    for line in std::fs::read_to_string(path).unwrap().lines() {
        let value: serde_json::Value = serde_json::from_str(line).unwrap();
        assert_eq!(value["remoteMs"], 120);
        assert!(value.get("url").is_none());
        assert!(value.get("path").is_none());
        assert!(value.get("refs").is_none());
    }
    let unavailable = directory.path().join("file");
    std::fs::write(&unavailable, b"not a directory").unwrap();
    record(&unavailable, serde_json::json!({"stage":"patch"}));
}
