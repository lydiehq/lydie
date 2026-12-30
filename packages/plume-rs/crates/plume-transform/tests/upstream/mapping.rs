use plume_transform::{Mappable, Mapping, StepMap};

fn mk(maps: &[&[i64; 3]], mirrors: &[(usize, usize)]) -> Mapping {
    let mut mapping = Mapping::default();
    for map in maps {
        mapping.append_map(StepMap::new(&[**map]), None);
    }
    for (from, to) in mirrors {
        mapping.set_mirror(*from, *to);
    }
    mapping
}

/// A position, what it maps to, the side, and whether it maps back.
type Case = (i64, i64, i64, bool);

fn test_mapping(mapping: Mapping, cases: &[Case]) {
    let inverted = mapping.invert();
    for (from, to, bias, back) in cases {
        assert_eq!(mapping.map(*from, *bias), *to);
        if *back {
            assert_eq!(inverted.map(*to, *bias), *from);
        }
    }
}

fn test_del(mapping: Mapping, pos: i64, side: i64, flags: &str) {
    let r = mapping.map_result(pos, side);
    let mut found = String::new();
    for (flag, set) in [
        ("d", r.deleted()),
        ("b", r.deleted_before()),
        ("a", r.deleted_after()),
        ("x", r.deleted_across()),
    ] {
        if set {
            found.push_str(flag);
        }
    }
    assert_eq!(found, flags);
}

mod mapping_ {
    use super::*;

    #[test]
    fn can_map_through_a_single_insertion() {
        let cases = [(0, 0, 1, true), (2, 6, 1, true), (2, 2, -1, true), (3, 7, 1, true)];
        test_mapping(mk(&[&[2, 0, 4]], &[]), &cases);
    }

    #[test]
    fn can_map_through_a_single_deletion() {
        test_mapping(
            mk(&[&[2, 4, 0]], &[]),
            &[
                (0, 0, 1, true),
                (2, 2, -1, true),
                (3, 2, 1, false),
                (6, 2, 1, true),
                (6, 2, -1, false),
                (7, 3, 1, true),
            ],
        );
    }

    #[test]
    fn can_map_through_a_single_replace() {
        test_mapping(
            mk(&[&[2, 4, 4]], &[]),
            &[
                (0, 0, 1, true),
                (2, 2, 1, true),
                (4, 6, 1, false),
                (4, 2, -1, false),
                (6, 6, -1, true),
                (8, 8, 1, true),
            ],
        );
    }

    #[test]
    fn can_map_through_a_mirrorred_delete_insert() {
        test_mapping(
            mk(&[&[2, 4, 0], &[2, 0, 4]], &[(0, 1)]),
            &[0, 2, 4, 6, 7].map(|pos| (pos, pos, 1, true)),
        );
    }

    #[test]
    fn cap_map_through_a_mirrorred_insert_delete() {
        test_mapping(
            mk(&[&[2, 0, 4], &[2, 4, 0]], &[(0, 1)]),
            &[0, 2, 3].map(|pos| (pos, pos, 1, true)),
        );
    }

    #[test]
    fn can_map_through_an_delete_insert_with_an_insert_in_between() {
        test_mapping(
            mk(&[&[2, 4, 0], &[1, 0, 1], &[3, 0, 4]], &[(0, 2)]),
            &[(0, 0), (1, 2), (4, 5), (6, 7), (7, 8)].map(|(from, to)| (from, to, 1, true)),
        );
    }

    #[test]
    fn assigns_the_correct_deleted_flags_when_deletions_happen_before() {
        test_del(mk(&[&[0, 2, 0]], &[]), 2, -1, "db");
        test_del(mk(&[&[0, 2, 0]], &[]), 2, 1, "b");
        test_del(mk(&[&[0, 2, 2]], &[]), 2, -1, "db");
        test_del(mk(&[&[0, 1, 0], &[0, 1, 0]], &[]), 2, -1, "db");
        test_del(mk(&[&[0, 1, 0]], &[]), 2, -1, "");
    }

    #[test]
    fn assigns_the_correct_deleted_flags_when_deletions_happen_after() {
        test_del(mk(&[&[2, 2, 0]], &[]), 2, -1, "a");
        test_del(mk(&[&[2, 2, 0]], &[]), 2, 1, "da");
        test_del(mk(&[&[2, 2, 2]], &[]), 2, 1, "da");
        test_del(mk(&[&[2, 1, 0], &[2, 1, 0]], &[]), 2, 1, "da");
        test_del(mk(&[&[3, 2, 0]], &[]), 2, -1, "");
    }

    #[test]
    fn assigns_the_correct_deleted_flags_when_deletions_happen_across() {
        test_del(mk(&[&[0, 4, 0]], &[]), 2, -1, "dbax");
        test_del(mk(&[&[0, 4, 0]], &[]), 2, 1, "dbax");
        test_del(mk(&[&[0, 4, 0]], &[]), 2, 1, "dbax");
        test_del(mk(&[&[0, 1, 0], &[4, 1, 0], &[0, 3, 0]], &[]), 2, 1, "dbax");
    }

    #[test]
    fn assigns_the_correct_deleted_flags_when_deletions_happen_around() {
        test_del(mk(&[&[4, 1, 0], &[0, 1, 0]], &[]), 2, -1, "");
        test_del(mk(&[&[2, 1, 0], &[0, 2, 0]], &[]), 2, -1, "dba");
        test_del(mk(&[&[2, 1, 0], &[0, 1, 0]], &[]), 2, -1, "a");
        test_del(mk(&[&[3, 1, 0], &[0, 2, 0]], &[]), 2, -1, "db");
    }

    #[test]
    fn doesnt_assign_deleted_flags_for_insertions() {
        let map = mk(&[&[4, 0, 2]], &[]);
        assert_eq!(map.map_result(4, -1).del_info, 0);
        assert_eq!(map.map_result(4, 1).del_info, 0);
    }

    #[test]
    fn can_slice_a_mapping() {
        let map = mk(&[&[0, 0, 1], &[5, 2, 0], &[1, 0, 4]], &[]);
        assert_eq!(map.slice(1, 2).map(2, 1), 2);
        assert_eq!(map.slice(0, 2).map(7, 1), 6);
        assert_eq!(map.slice(1, 3).map(10, 1), 12);
    }

    #[test]
    fn can_append_a_sliced_mapping() {
        let mut map = mk(&[&[3, 1, 2]], &[]);
        map.append_mapping(&mk(&[&[0, 0, 1], &[5, 2, 0], &[1, 0, 4]], &[]).slice(1, 2));
        assert_eq!(map.maps().len(), 2);
        assert_eq!(map.map(7, 1), 6);
    }

    #[test]
    fn preserves_mirror_information_when_appending_sliced_mappings() {
        let mut map = mk(&[&[3, 1, 2], &[10, 1, 0]], &[]);
        let other = mk(&[&[0, 0, 1], &[0, 1, 0], &[3, 1, 0], &[3, 0, 1]], &[(0, 1), (2, 3)]);
        map.append_mapping(&other.slice_from(1));
        assert_eq!(map.get_mirror(2), None);
        assert_eq!(map.get_mirror(3), Some(4));
    }

    #[test]
    fn can_invert_a_sliced_mapping() {
        let map = mk(&[&[0, 0, 1], &[5, 2, 0], &[1, 0, 4]], &[]);
        assert_eq!(map.slice(1, 2).invert().map(10, 1), 12);
        assert_eq!(map.slice(0, 2).invert().map(10, 1), 11);
        assert_eq!(map.slice(1, 3).invert().map(10, 1), 8);
    }

    #[test]
    fn preserves_mirror_information_when_inverting_sliced_mappings() {
        let map = mk(&[&[0, 0, 5], &[10, 0, 3], &[10, 3, 0], &[20, 0, 1]], &[(1, 2)]);
        let inverted = map.slice(1, 3).invert();
        assert_eq!(inverted.get_mirror(0), Some(1));
        assert_eq!(inverted.get_mirror(1), Some(0));
        let mut appended = mk(&[&[0, 0, 2]], &[]);
        appended.append_mapping_inverted(&map.slice(1, 3));
        assert_eq!(appended.get_mirror(1), Some(2));
    }
}
