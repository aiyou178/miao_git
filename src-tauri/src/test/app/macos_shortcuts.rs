use super::*;

#[test]
fn maps_command_digits_and_preserves_other_shortcuts() {
    let command = NSEventModifierFlags::Command;
    for number in 1..=9 {
        assert_eq!(tab_number(&number.to_string(), command), Some(number));
        assert_eq!(
            tab_number(
                &number.to_string(),
                command | NSEventModifierFlags::CapsLock
            ),
            Some(number)
        );
    }
    for value in ["0", "10", "", "a", "１"] {
        assert_eq!(tab_number(value, command), None);
    }
    for flags in [
        NSEventModifierFlags::empty(),
        NSEventModifierFlags::Control,
        command | NSEventModifierFlags::Shift,
        command | NSEventModifierFlags::Option,
        command | NSEventModifierFlags::Control,
    ] {
        assert_eq!(tab_number("1", flags), None);
    }
}
