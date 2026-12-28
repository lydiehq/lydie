use plume_model::Str;
use plume_yjs::{Any, Decoder, Encoder};

use crate::common::Random;

const MAX_SAFE: u64 = (1 << 53) - 1;

fn uint(number: u64) -> Vec<u8> {
    let mut to = Encoder::default();
    to.var_uint(number);
    assert_eq!(Decoder::new(&to.out).var_uint().unwrap(), number);
    to.out
}

fn int(number: f64) {
    let mut to = Encoder::default();
    to.var_int(number);
    assert_eq!(Decoder::new(&to.out).var_int().unwrap(), number);
}

fn any(value: &Any) {
    let mut to = Encoder::default();
    to.any(value);
    let read = Decoder::new(&to.out).any().unwrap();
    assert_eq!(format!("{read:?}"), format!("{:?}", value.clone().shared()));
}

fn string(text: &str) {
    let mut to = Encoder::default();
    to.string(&Str::from(text));
    assert_eq!(Decoder::new(&to.out).string().unwrap(), Str::from(text));
}

#[test]
fn golang_binary_encoding_compatibility() {
    let tests: [(u64, &[u8]); 20] = [
        (0, &[0]),
        (1, &[1]),
        (128, &[128, 1]),
        (200, &[200, 1]),
        (32, &[32]),
        (500, &[244, 3]),
        (256, &[128, 2]),
        (700, &[188, 5]),
        (1024, &[128, 8]),
        (1025, &[129, 8]),
        (4048, &[208, 31]),
        (5050, &[186, 39]),
        (1000000, &[192, 132, 61]),
        (34951959, &[151, 166, 213, 16]),
        (2147483646, &[254, 255, 255, 255, 7]),
        (2147483647, &[255, 255, 255, 255, 7]),
        (2147483648, &[128, 128, 128, 128, 8]),
        (2147483700, &[180, 128, 128, 128, 8]),
        (4294967294, &[254, 255, 255, 255, 15]),
        (4294967295, &[255, 255, 255, 255, 15]),
    ];
    for (number, bytes) in tests {
        assert_eq!(uint(number), bytes);
    }
}

#[test]
fn any_encode_date() {
    any(&Any::Number(1_766_000_000_123.0));
}

#[test]
fn encode_max_32bit_uint() {
    uint(u64::from(u32::MAX));
}

#[test]
fn var_uint_encoding() {
    let parts = (1 << 9) | 3;
    let numbers =
        [42, parts, (1 << 17) | parts, (1 << 25) | (1 << 17) | parts, 2839012934, MAX_SAFE];
    numbers.iter().for_each(|number| drop(uint(*number)));
}

#[test]
fn var_int_encoding() {
    let parts = (1 << 9) | 3;
    let numbers =
        [42, parts, (1 << 17) | parts, (1 << 25) | (1 << 17) | parts, 691529286, MAX_SAFE];
    numbers.iter().for_each(|number| int(-(*number as f64)));
    int(MAX_SAFE as f64);
}

#[test]
fn repeat_var_uint_encoding() {
    let mut random = Random::new(2);
    (0..2000).for_each(|_| drop(uint(random.int(0, (1 << 28) - 1))));
}

#[test]
fn repeat_var_uint_encoding_53bit() {
    let mut random = Random::new(3);
    (0..2000).for_each(|_| drop(uint(random.int(0, MAX_SAFE))));
}

#[test]
fn repeat_var_int_encoding() {
    let mut random = Random::new(4);
    (0..2000)
        .for_each(|_| int(random.int(0, u64::from(u32::MAX) * 2) as f64 - f64::from(u32::MAX)));
}

#[test]
fn repeat_var_int_encoding_53bit() {
    let mut random = Random::new(5);
    for _ in 0..2000 {
        let number = random.int(0, MAX_SAFE) as f64;
        int(if random.bool() { number } else { -number });
    }
}

fn some_any(random: &mut Random, depth: u64) -> Any {
    match random.int(0, 10) {
        0 => Any::BigInt(random.next() as i64),
        1 => Any::Undefined,
        2 => Any::Null,
        3 => Any::Number(random.int(0, MAX_SAFE) as f64 * if random.bool() { 1.0 } else { -1.0 }),
        4 => Any::Number(random.next() as f64 / u64::MAX as f64),
        5 => Any::Bool(true),
        6 => Any::Bool(false),
        7 => Any::Str(random.utf16().as_str().into()),
        8 if depth < 20 => Any::object(vec![("val".into(), some_any(random, depth + 1))]),
        9 if depth < 4 => {
            let count = random.int(0, 6);
            Any::Array(std::sync::Arc::new(
                (0..count).map(|_| some_any(random, depth + 1)).collect(),
            ))
        }
        _ => Any::Buffer((0..random.int(0, 50)).map(|_| random.int(0, 255) as u8).collect()),
    }
}

#[test]
fn repeannt_any_encoding() {
    let mut random = Random::new(6);
    (0..2000).for_each(|_| any(&some_any(&mut random, 0)));
}

#[test]
fn string_encoding() {
    ["hello", "test!", "☺☺☺", "", "1234", "쾟", "龟", "😝"].iter().for_each(|own| string(own));
}

#[test]
fn repeat_string_encoding() {
    let mut random = Random::new(7);
    (0..500).for_each(|_| string(&random.utf16()));
}

#[test]
fn overflow_string_decoding() {
    let mut random = Random::new(8);
    let mut text = String::new();
    while text.len() < 40_000 {
        text += &random.utf16();
    }
    string(&text);
}

#[test]
fn large_number_encoding() {
    any(&Any::Number(-2.2062063918362897e+50));
    any(&Any::BigInt(-(MAX_SAFE as i64)));
    any(&Any::Number(0.123_456_789_012));
    any(&Any::Number(0.5));
}

#[test]
fn invalid_var_int_encoding() {
    assert!(Decoder::new(&[255]).var_int().is_err());
    assert!(Decoder::new(&[255]).var_uint().is_err());
}
