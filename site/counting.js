// The numbers here belong to worked examples. Real PRs link to the current
// snapshot rather than copying editor totals that can change with curation.
import { el } from "./lib.js";

const p = (...text) => el("p", {}, ...text);
const strong = (text) => el("strong", {}, text);
const code = (text) => el("code", {}, text);
const link = (href, text) => el("a", { class: "link", href }, text);

// Static examples, not sortable reports. Keep the row labels readable on phones.
function example(label, columns, rows) {
  return el("table", { "aria-label": label },
    el("thead", {}, el("tr", {}, columns.map((title, i) =>
      el("th", { scope: "col", class: i ? "n" : null }, title)))),
    el("tbody", {}, rows.map(([name, ...counts]) => el("tr", {},
      el("th", { scope: "row" }, name), counts.map((n) => el("td", { class: "n" }, n))))));
}

export function howWeCount(sectionHeading, github) {
  const pr = (repo, number, label = `#${number}`) => github
    ? link(`#/pr/${repo}/${number}?section=overview`, label) : label;
  const sections = [];
  function section(id, title, ...body) {
    sections.push(link(`#/how-we-count?section=${id}`, title));
    return el("section", {}, sectionHeading(title, id, { level: "h3" }), ...body);
  }

  const article = el("article", { class: "counting" },
    el("div", { class: "report-head" }, sectionHeading("How we count", "overview")),
    !github && el("p", { class: "note" }, "This Git-only snapshot credits lines to commit authors. The examples below describe the full build, which also traces pull requests and counts GitHub activity."),
    p("One pull request can give one person a commit, another a co-author credit, and both credit for editing the same line. Here’s how to read those numbers."),

    section("edits", "Who changed this line?",
      p("Ada opens a pull request and changes a setting from ", code("limit: 10"), " to ", code("limit: 20"),
        ". If her change lands as a single commit, she gets ", strong("1 commit, 1 addition and 1 removal"),
        ". Replacing a line counts on both sides."),
      p("Now suppose Ben changes ", code("20"), " to ", code("30"), " before the PR lands. The team combines both commits into one, a ",
        el("em", {}, "squash"), ". Git lists Ada as the author and names Ben in a ", code("Co-authored-by"), " declaration."),
      example("Credit for the squashed commit", ["Measure", "Ada", "Ben", "Total"], [
        ["Commits", 1, 0, 1], ["Co-authored", 0, 1, 1], ["Added", 0, 1, 1], ["Removed", 1, 0, 1],
      ]),
      p(strong("Ada removed 10. Ben added 30."), " The default branch never contained ", code("20"),
        ". On the PR page, you’ll see two views of this work."),
      example("Branch activity compared with the final change", ["View", "Added", "Removed"], [
        ["Branch activity (both revisions)", 2, 2], ["Edits at landing (10 to 30)", 1, 1],
      ]),
      p("Only edits at landing enter project line totals. Omit Ben’s co-author declaration and his addition still counts. Name him twice and he still gets just one co-author credit.")),

    section("nested", "What if one PR lands inside another?",
      p("In the UCP specification, ", pr("ucp", 692), " merged into ", pr("ucp", 603), " and then into ", pr("ucp", 602),
        ". All three count as landed proposals. A line that traveled through all three enters project totals once, when it reaches the default branch. We follow it back through the PRs to find its editor."),
      p("Sometimes two paths lead to the same edit. ", pr("python-sdk", 21, "Python SDK #21"),
        " contained both the original commits from ", pr("python-sdk", 5), " and their squash. If both paths lead to the same original commit, file and line for that addition or removal, we count it once.")),

    section("gaps", "What if we can’t identify the editor?",
      p(strong("Unresolved edit"), " means Git history doesn’t establish a unique source. ",
        strong("Editor without a profile"), " means we found the source commit but couldn’t link its author to a contributor."),
      p("Both stay in project totals. Neither goes to the PR opener or their organization by default.")),

    section("files", "What about generated files?",
      p("Suppose a PR adds a five-line generator and 500 lines of generated output. All ", strong("505 additions"),
        " count at landing. Branch activity excludes recognized generated paths and replayed commits. Imported text counts too."),
      p("We count non-merge commits reachable from the default branch. The commit author gets one file touch per changed file. Editing the same file in three counted commits gives three touches. Binary files count as file touches but contribute no text lines. For commits without a matching PR, the Git author also gets the line counts.")),

    section("proposals", "What if a proposal doesn’t land?",
      p("Every pull request counts as ", strong("Proposed"), ", regardless of outcome."),
      el("dl", {},
        el("dt", {}, "Landed"), el("dd", {}, "Merged into any branch, including another PR’s branch."),
        el("dt", {}, "Open"), el("dd", {}, "Still open."),
        el("dt", {}, "Withdrawn"), el("dd", {}, "Closed without merging by its author."),
        el("dt", {}, "Declined"), el("dd", {}, "Closed without merging by someone else, or the closer is unknown.")),
      p("Say you open four PRs, one in each category. Your ", strong("Accepted"), " rate is ", strong("50%"),
        ": one landed out of one landed plus one declined. Open and withdrawn PRs don’t enter the rate. Reviews and comments count regardless of outcome.")),

    section("reviews", "How do reviews and comments differ?",
      p("You review a colleague’s PR twice, write a summary both times and leave three inline comments. That’s ",
        strong("1 review and 5 comments"), ". Reviews count distinct reviewer–PR pairs. Comments count individual contributions to the conversation, including written review summaries."),
      p("Replies on your own PR count as comments. Reviewing your own PR doesn’t earn a review. Filing an issue counts once, regardless of how it’s resolved.")),

    section("affiliation", "Who gets organization credit?",
      p("We use the contributor’s recorded affiliation on the date of the activity. For edits, that’s when the change landed on the default branch. A new employer doesn’t inherit past work."),
      p("Affiliations are maintained explicitly. We don’t automatically infer them from email domains or GitHub profile descriptions.")),

    section("scope", "What’s included?",
      p("Activity covers the ", link("#/repos", "listed repositories"), ". Governance repositories, this tracker, GitHub Discussions and standalone commit comments are outside the totals."),
      p("These figures describe recorded contributions. They don’t measure effort, impact or adoption.")));

  return [el("div", { class: "reading" }, article,
    el("aside", { "aria-label": "On this page" }, sections))];
}
