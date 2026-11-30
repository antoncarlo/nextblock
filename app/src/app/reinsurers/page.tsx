import { TopicPage, topicMetadata } from '@/lib/site/topic-page';

const HREF = '/reinsurers';

export const metadata = topicMetadata(HREF);

export default function Page() {
  return <TopicPage href={HREF} />;
}
