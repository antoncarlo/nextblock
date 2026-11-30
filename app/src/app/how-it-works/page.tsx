import { TopicPage, topicMetadata } from '@/lib/site/topic-page';

const HREF = '/how-it-works';

export const metadata = topicMetadata(HREF);

export default function Page() {
  return <TopicPage href={HREF} />;
}
