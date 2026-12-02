import { BookOpen } from "lucide-react";
import { Card, PageHeader } from "@/components/editorial/ui";

const STEPS = [
  ["Write and publish a story", "Open Articles, write the headline, summary and body, then Publish. Use *italics* in the summary for a magazine name. Pin it from Front page when it should lead."],
  ["Enter and publish a review", "Pick a style, enter the score and ABV, choose the issue, and Publish. It reaches the finder within about a minute."],
  ["Set up an issue", "Add it under Issues, tag the reviews, then select the issue in the library and publish or schedule them together."],
  ["Upload an image", "Add an image on the story or rating. Set the caption, credit and alt text. It is filed in the media library."],
  ["Clear a review", "On the review queue, write what you checked, then Clear review. The note stays in History."],
  ["Who changed it", "Open the document and choose History."],
];

export default function GuidePage() {
  return <>
    <PageHeader icon={BookOpen} title="Editor guide" lede="The weekly work: stories, reviews, issues, images, and history." />
    <div className="ed-stack">
      {STEPS.map(([title, text]) => <Card key={title}><h2 className="ed-section-title">{title}</h2><p>{text}</p></Card>)}
    </div>
  </>;
}
