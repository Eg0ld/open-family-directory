import TreeScreen from '@/components/ui/TreeScreen';

// / and /map. The tree lives here rather than in the two pages so that it
// stays mounted, with its place, when the person switches between tree and
// map. The pages themselves render nothing.
export default function TreeLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <TreeScreen />
      {children}
    </>
  );
}
