import { TopicPage, topicMetadata } from '@/lib/site/topic-page';

const HREF = '/protocol';

export const metadata = topicMetadata(HREF);

export default function Page() {
  return <TopicPage href={HREF} />;
}
