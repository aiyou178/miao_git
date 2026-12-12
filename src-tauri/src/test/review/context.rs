use super::*;

#[test]
fn windows_are_directional_and_preserve_offsets_and_blank_lines() {
    let text = (1..=70)
        .map(|n| format!("line {n}\r\n"))
        .collect::<String>();
    let mut gap = Gap {
        old_start: 4,
        new_start: 9,
        length: Some(53),
        direction: Direction::Before,
    };
    let before = gap.read(text.as_bytes()).unwrap();
    assert_eq!(
        (before.old_start, before.new_start, before.total_lines),
        (37, 42, 70)
    );
    assert_eq!(before.lines.len(), 20);
    assert_eq!(before.lines[19], "line 61");
    gap.direction = Direction::After;
    let after = gap.read(text.as_bytes()).unwrap();
    assert_eq!((after.old_start, after.new_start), (4, 9));
    assert_eq!(after.lines[0], "line 9");
    assert_eq!(after.lines[19], "line 28");
    let tail = Gap {
        old_start: 1,
        new_start: 2,
        length: None,
        ..gap
    };
    let page = tail.read(b"a\n\nend").unwrap();
    assert_eq!(page.lines, ["", "end"]);
    assert_eq!(page.total_lines, 3);
    assert!(tail.read(b"a\n").unwrap().lines.is_empty());
}

#[test]
fn malformed_ranges_and_non_text_are_rejected() {
    let gap = Gap {
        old_start: 1,
        new_start: 1,
        length: Some(1),
        direction: Direction::After,
    };
    for malformed in [
        Gap {
            new_start: 0,
            ..gap
        },
        Gap {
            new_start: 3,
            ..gap
        },
        Gap {
            length: Some(usize::MAX),
            ..gap
        },
        Gap {
            old_start: usize::MAX,
            ..gap
        },
    ] {
        assert!(malformed.read(b"a\nb").is_err());
    }
    assert!(gap.read(b"a\0b").is_err());
    assert!(gap.read(&[0xff]).is_err());
    assert!(gap.read(&vec![b'x'; 2 * 1024 * 1024 + 1]).is_err());
}
