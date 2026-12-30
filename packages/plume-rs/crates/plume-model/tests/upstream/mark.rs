use std::sync::LazyLock;

use plume_model::testing::{builders, json, mark as base, mark_with};
use plume_model::{Mark, Marks, Node, Schema, Value, a, attrs, doc, em, p};

static CUSTOM: LazyLock<Schema> = LazyLock::new(|| {
    Schema::new(&json(
        r#"{
          "nodes": {
            "doc": { "content": "paragraph+" },
            "paragraph": { "content": "text*" },
            "text": {}
          },
          "marks": {
            "remark": { "attrs": { "id": {} }, "excludes": "", "inclusive": false },
            "user": { "attrs": { "id": {} }, "excludes": "_" },
            "strong": { "excludes": "em-group" },
            "em": { "group": "em-group" }
          }
        }"#,
    ))
    .unwrap()
});

fn em_() -> Mark {
    base("em")
}

fn strong() -> Mark {
    base("strong")
}

fn code() -> Mark {
    base("code")
}

fn link(href: &str) -> Mark {
    mark_with("link", attrs! { href: href })
}

fn titled(href: &str, title: &str) -> Mark {
    mark_with("link", attrs! { href: href, title: title })
}

fn custom(name: &str, attrs: Value) -> Mark {
    CUSTOM.mark_type(name).unwrap().create(&attrs).unwrap()
}

fn remark(id: i64) -> Mark {
    custom("remark", attrs! { id: id })
}

fn user(id: i64) -> Mark {
    custom("user", attrs! { id: id })
}

fn custom_em() -> Mark {
    custom("em", Value::Null)
}

fn custom_strong() -> Mark {
    custom("strong", Value::Null)
}

fn set<const N: usize>(marks: [Mark; N]) -> Marks {
    marks.to_vec().into()
}

fn same_set<const N: usize, const M: usize>(a: [Mark; N], b: [Mark; M]) -> bool {
    set(a).same_set(&set(b))
}

fn is_same<const N: usize>(marks: Marks, expected: [Mark; N]) {
    assert!(marks.same_set(&set(expected)), "{marks:?}");
}

mod mark_ {
    use super::*;
    mod create {
        use super::*;
        #[test]
        fn checks_attributes_on_mark_creation() {
            let link = builders().schema.mark_type("link").unwrap();
            let error = link.create(&attrs! { href: 55 }).unwrap_err();
            assert!(error.message().contains("Expected value of type string"), "{error}");
        }
    }

    mod sameset {
        use super::*;
        #[test]
        fn returns_true_for_two_empty_sets() {
            assert!(same_set([], []));
        }

        #[test]
        fn returns_true_for_simple_identical_sets() {
            assert!(same_set([em_(), strong()], [em_(), strong()]));
        }

        #[test]
        fn returns_false_for_different_sets() {
            assert!(!same_set([em_(), strong()], [em_(), code()]));
        }

        #[test]
        fn returns_false_when_set_size_differs() {
            assert!(!same_set([em_(), strong()], [em_(), strong(), code()]));
        }

        #[test]
        fn recognizes_identical_links_in_set() {
            assert!(same_set([link("http://foo"), code()], [link("http://foo"), code()]));
        }

        #[test]
        fn recognizes_different_links_in_set() {
            assert!(!same_set([link("http://foo"), code()], [link("http://bar"), code()]));
        }
    }

    mod eq {
        use super::*;
        #[test]
        fn considers_identical_links_to_be_the_same() {
            assert!(link("http://foo") == link("http://foo"));
        }

        #[test]
        fn considers_different_links_to_differ() {
            assert!(link("http://foo") != link("http://bar"));
        }

        #[test]
        fn considers_links_with_different_titles_to_differ() {
            assert!(titled("http://foo", "A") != titled("http://foo", "B"));
        }
    }

    mod addtoset {
        use super::*;
        #[test]
        fn can_add_to_the_empty_set() {
            is_same(em_().add_to_set(&set([])), [em_()]);
        }

        #[test]
        fn is_a_no_op_when_the_added_thing_is_in_set() {
            is_same(em_().add_to_set(&set([em_()])), [em_()]);
        }

        #[test]
        fn adds_marks_with_lower_rank_before_others() {
            is_same(em_().add_to_set(&set([strong()])), [em_(), strong()]);
        }

        #[test]
        fn adds_marks_with_higher_rank_after_others() {
            is_same(strong().add_to_set(&set([em_()])), [em_(), strong()]);
        }

        #[test]
        fn replaces_different_marks_with_new_attributes() {
            is_same(
                link("http://bar").add_to_set(&set([link("http://foo"), em_()])),
                [link("http://bar"), em_()],
            );
        }

        #[test]
        fn does_nothing_when_adding_an_existing_link() {
            is_same(
                link("http://foo").add_to_set(&set([em_(), link("http://foo")])),
                [em_(), link("http://foo")],
            );
        }

        #[test]
        fn puts_code_marks_at_the_end() {
            is_same(
                code().add_to_set(&set([em_(), strong(), link("http://foo")])),
                [em_(), strong(), link("http://foo"), code()],
            );
        }

        #[test]
        fn puts_marks_with_middle_rank_in_the_middle() {
            is_same(strong().add_to_set(&set([em_(), code()])), [em_(), strong(), code()]);
        }

        #[test]
        fn allows_nonexclusive_instances_of_marks_with_the_same_type() {
            is_same(remark(2).add_to_set(&set([remark(1)])), [remark(1), remark(2)]);
        }

        #[test]
        fn doesnt_duplicate_identical_instances_of_nonexclusive_marks() {
            is_same(remark(1).add_to_set(&set([remark(1)])), [remark(1)]);
        }

        #[test]
        fn clears_all_others_when_adding_a_globally_excluding_mark() {
            is_same(user(1).add_to_set(&set([remark(1), custom_em()])), [user(1)]);
        }

        #[test]
        fn does_not_allow_adding_another_mark_to_a_globally_excluding_mark() {
            is_same(custom_em().add_to_set(&set([user(1)])), [user(1)]);
        }

        #[test]
        fn does_overwrite_a_globally_excluding_mark_when_adding_another_instance() {
            is_same(user(2).add_to_set(&set([user(1)])), [user(2)]);
        }

        #[test]
        fn doesnt_add_anything_when_another_mark_excludes_the_added_mark() {
            is_same(
                custom_em().add_to_set(&set([remark(1), custom_strong()])),
                [remark(1), custom_strong()],
            );
        }

        #[test]
        fn remove_excluded_marks_when_adding_a_mark() {
            is_same(
                custom_strong().add_to_set(&set([remark(1), custom_em()])),
                [remark(1), custom_strong()],
            );
        }
    }

    mod removefromset {
        use super::*;
        #[test]
        fn is_a_no_op_for_the_empty_set() {
            is_same(em_().remove_from_set(&set([])), []);
        }

        #[test]
        fn can_remove_the_last_mark_from_a_set() {
            is_same(em_().remove_from_set(&set([em_()])), []);
        }

        #[test]
        fn is_a_no_op_when_the_mark_isnt_in_the_set() {
            is_same(strong().remove_from_set(&set([em_()])), [em_()]);
        }

        #[test]
        fn can_remove_a_mark_with_attributes() {
            is_same(link("http://foo").remove_from_set(&set([link("http://foo")])), []);
        }

        #[test]
        fn doesnt_remove_a_mark_when_its_attrs_differ() {
            is_same(
                titled("http://foo", "title").remove_from_set(&set([link("http://foo")])),
                [link("http://foo")],
            );
        }
    }

    mod resolvedpos_marks {
        use super::*;
        fn is_at(doc: impl std::ops::Deref<Target = Node>, pos: i64, mark: Mark, result: bool) {
            assert_eq!(mark.is_in_set(&doc.resolve(pos).unwrap().marks()), result);
        }

        #[test]
        fn recognizes_a_mark_exists_inside_marked_text() {
            let doc = doc!(p!(em!("fo<a>o")));
            is_at(doc.clone(), doc.tag("a"), em_(), true);
        }

        #[test]
        fn recognizes_a_mark_doesnt_exist_in_non_marked_text() {
            let doc = doc!(p!(em!("fo<a>o")));
            is_at(doc.clone(), doc.tag("a"), strong(), false);
        }

        #[test]
        fn considers_a_mark_active_after_the_mark() {
            let doc = doc!(p!(em!("hi"), "<a> there"));
            is_at(doc.clone(), doc.tag("a"), em_(), true);
        }

        #[test]
        fn considers_a_mark_inactive_before_the_mark() {
            let doc = doc!(p!("one <a>", em!("two")));
            is_at(doc.clone(), doc.tag("a"), em_(), false);
        }

        #[test]
        fn considers_a_mark_active_at_the_start_of_the_textblock() {
            let doc = doc!(p!(em!("<a>one")));
            is_at(doc.clone(), doc.tag("a"), em_(), true);
        }

        #[test]
        fn notices_that_attributes_differ() {
            let doc = doc!(p!(a!("li<a>nk")));
            is_at(doc.clone(), doc.tag("a"), link("http://baz"), false);
        }

        fn marks_at(pos: i64) -> Marks {
            let text = |text: &str, marks: &[Mark]| CUSTOM.text(text, Some(marks)).unwrap();
            let paragraph = |content: Vec<Node>| {
                CUSTOM.node("paragraph", &Value::Null, Some(content.into()), None).unwrap()
            };
            let content = vec![
                // 1
                paragraph(vec![text("one", &[remark(1), custom_strong()]), text("two", &[])]),
                // 9
                paragraph(vec![
                    text("one", &[]),
                    text("two", &[remark(1)]),
                    text("three", &[remark(1)]),
                ]),
                // 22
                paragraph(vec![text("one", &[remark(2)]), text("two", &[remark(1)])]),
            ];
            let doc = CUSTOM.node("doc", &Value::Null, Some(content.into()), None).unwrap();
            doc.resolve(pos).unwrap().marks()
        }

        #[test]
        fn omits_non_inclusive_marks_at_end_of_mark() {
            is_same(marks_at(4), [custom_strong()]);
        }

        #[test]
        fn includes_non_inclusive_marks_inside_a_text_node() {
            is_same(marks_at(3), [remark(1), custom_strong()]);
        }

        #[test]
        fn omits_non_inclusive_marks_at_the_end_of_a_line() {
            is_same(marks_at(20), []);
        }

        #[test]
        fn includes_non_inclusive_marks_between_two_marked_nodes() {
            is_same(marks_at(15), [remark(1)]);
        }

        #[test]
        fn excludes_non_inclusive_marks_at_a_point_where_mark_attrs_change() {
            is_same(marks_at(25), []);
        }
    }
}
