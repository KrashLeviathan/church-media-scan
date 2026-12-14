import { useEffect } from "react";
import { initAccount, useAccount } from "../lib/account";
import { Header } from "./Header";
import { CameraIcon } from "./Icons";
import { usePageTitle } from "../lib/title";

export function AboutPage() {
  usePageTitle("About");
  const account = useAccount();
  useEffect(initAccount, []);
  return (
    <div className="app">
      <Header account={account} />
      <main id="main" tabIndex={-1}>
        <article className="card about">
          <p className="eyebrow">About Media Scan</p>
          <h1>A quick first pass, not the final word</h1>
          <p>
            Kids come home from the library with a stack of fifty books, and no parent has time to read them all that
            week. Media Scan gives you a fast, faith-informed first look at each one, so you can see which ones deserve a
            closer look before your kids dive in.
          </p>

          <h2>What it does</h2>
          <ol>
            <li>
              <strong>Identifies the title.</strong> Take or paste a photo of a cover, box art or title screen, or type a
              title. The AI you choose works out exactly which book, movie, show, game or album it is, and you confirm it.
            </li>
            <li>
              <strong>Gathers facts.</strong> The app looks the title up in public catalogs (Open Library and Google
              Books), and the AI searches the web for that exact work, one topic at a time, in detailed sources such as
              the IMDb Parents Guide, Plugged In and Common Sense Media. For TV shows it covers every season.
            </li>
            <li>
              <strong>Writes a guide.</strong> You get a summary, a suggested age, a rundown of what's in it (violence,
              language, romance, sexuality and gender identity, substances, spiritual content, attitudes, consumerism), how
              its message compares with a Protestant Christian worldview, and questions to talk through with your child. Each rating names its source, and the guide lists the pages the AI
              read. If no source confirms that something is absent, the guide says "Not verified" rather than "None".
            </li>
            <li>
              <strong>Lets you share it.</strong> Send the guide to a spouse or friend as a short link, and find it
              again later under History.
            </li>
          </ol>
          <p>
            <strong>In a hurry?</strong> Slide <strong>How thorough?</strong> on the scan page to the left. Its two
            quick stops skip the confirm step and the full review: one quick step answers the big questions (LGBTQ
            characters? nudity? how much violence or bad language?) on a single dashboard. The quickest gives the AI's
            best guess from what it already knows; the next one searches the web briefly and names its sources. Both
            are less accurate than a full guide and can miss things. You can turn any quick check into a full guide
            with one tap. The two full-guide stops differ in how strong a model writes the guide.
          </p>

          <h2>Take it with a grain of salt</h2>
          <p>
            Every guide is written by AI. It can miss things, get details wrong or misjudge a book it knows little about.
            It flags what it can't verify, but it is a tool for sorting the pile, not a substitute for your judgment.{" "}
            <strong>Parents, not AI, are responsible for reviewing and approving what their kids read and watch.</strong>{" "}
            When a guide raises a question, preview the work yourself or read a trusted review before deciding.
          </p>

          <h2>Your data</h2>
          <ul>
            <li>
              You can bring your own API key from Google (Gemini), Anthropic (Claude) or OpenAI, with no account. Your
              photos and key go straight from your browser to that provider, and you pay them directly, usually a few
              cents per guide.
            </li>
            <li>
              Or, if a site admin has given you access, sign in with Google and use the included AI instead. Your photos
              then pass through this site on their way to the AI provider, but are never saved or logged.
            </li>
            <li>
              Your photos are never kept. Each finished guide is saved for 30 days so you can find it again and share it,
              then deleted. You can delete one sooner from History.
            </li>
            <li>
              Only you can see your list of guides: your Google account's, if you're signed in, or otherwise this
              browser's. A guide's link opens that one guide for anyone you send it to, until it expires, and adds it
              to their own list so they can find it again.
            </li>
            <li>
              If you sign in, the site also keeps your Google name, email and profile picture link, when you signed in,
              whether you have access, and how much of the included AI you've used (number of requests, not their
              content).
            </li>
          </ul>

          <div className="actions">
            <a className="button" href="/">
              <CameraIcon size={18} />
              Scan something
            </a>
          </div>
        </article>
      </main>
    </div>
  );
}
