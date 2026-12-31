// The study page (study.html): one section per proposal question. Charts: ../study/.
import { pageHref, publicFeed, west89 } from "../data/config.ts";
import { setClient } from "../data/client.ts";
import { installSyntheticIfRequested } from "../study/syntheticClient.ts";
import { StudyPage } from "../study/StudyPage.tsx";
import { mount } from "./mount.tsx";

// The older study dashboard expects a different experiment and data source.
if (publicFeed) {
  window.location.replace(pageHref(west89 ? "about" : "home"));
} else {
  if (typeof window !== "undefined") installSyntheticIfRequested(window.location.search, setClient);
  mount(<StudyPage />);
}
