import { useEffect } from "react";
import { initAccount, useAccount } from "../lib/account";
import { Header } from "./Header";
import { CameraIcon } from "./Icons";
import { analyticsId } from "../lib/analytics";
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
          <h1>About Media Scan</h1>
          <p>
            Your kids come home from the library with a stack of books, and you don't have time to pre-read all of them
            before bedtime. Media Scan gives you a fast overview of a book, movie, show, game, or album through a
            "Christian" lens (as much as you can call an AI review that) to help sort out which ones are probably fine
            and which ones need a closer look.
          </p>

          <h2>How it works</h2>
          <ol>
            <li>
              <strong>Snap or search.</strong> Take a photo of a cover, box art, or title screen, or just search by title.
              The AI figures out the exact title and asks you to confirm it.
            </li>
            <li>
              <strong>Gather the facts.</strong> The app checks public catalogs (Open Library and Google Books) and
              searches detailed review sites like IMDb Parents Guide, Plugged In, and Common Sense Media. For TV shows, it
              looks at every season.
            </li>
            <li>
              <strong>Read the guide.</strong> You get a summary, a suggested age, a content breakdown (violence,
              language, romance, sexuality and gender identity, substances, magic and spiritual themes, attitudes, and
              consumerism), how it lines up with a Protestant Christian worldview, and discussion questions for your
              kids. Every rating cites its source. If no source explicitly confirms something is absent, the guide marks
              it "Not verified" instead of guessing "None."
            </li>
            <li>
              <strong>Share or save.</strong> Send a short link to your spouse or a friend, or pull the guide back up
              later in your History.
            </li>
          </ol>

          <h2>How the guides are written</h2>
          <p>
            The guides aim to inform rather than alarm. They describe what's in a work in plain, respectful terms and
            compare its message with historic Christian teaching, then leave the decision to you. They comment on the
            work, not on the people who made it or the people it portrays. Storybook fantasy, like Narnia or a fairy
            tale, isn't flagged just for having magic, and when nothing in a title stands out as a concern, the guide
            says so.
          </p>

          <h2>Short on time?</h2>
          <p>
            Use the <strong>How thorough?</strong> slider on the scan page to trade depth for speed:
          </p>
          <ul>
            <li>
              <strong>Quickest (far left):</strong> Skips the confirmation step and gives you a single dashboard
              answering the big questions (violence, language, nudity, etc.) based on what the AI already knows.
            </li>
            <li>
              <strong>Quick + Web:</strong> Still skips straight to the dashboard, but runs a brief web search and cites
              its sources.
            </li>
            <li>
              <strong>Standard Guide and Deep Guide (the two options on the right side of the slider):</strong> Run the
              complete process above. Standard Guide uses a faster model; Deep Guide does more in-depth web research with
              the best model, and takes about a minute.
            </li>
          </ul>
          <p>
            Both quick modes are less thorough and can miss things, so you can upgrade any quick check into a full guide
            with one tap.
          </p>

          <h2>A quick reality check</h2>
          <p>
            AI writes these guides, which means it can miss details, get things wrong, or misjudge obscure titles. Use it
            to sort the pile, then use your own judgment—if a guide flags something questionable, flip through the book
            or read a trusted review yourself before giving it the green light. You know your kids best, and shepherding
            what they take in is ultimately your responsibility.
          </p>
          <p>
            Media Scan isn't affiliated with or endorsed by the review sites, catalogs or AI providers it uses or links
            to. A guide summarizes what those sources say and may get it wrong, so follow the links to read them
            directly.
          </p>

          <h2>Privacy and your data</h2>
          <ul>
            <li>
              <strong>Bring your own key:</strong> Whether you choose to create an account or not, you can plug in your
              own API key from Google (Gemini), Anthropic (Claude), or OpenAI. Your photos and key go straight from your
              browser to that provider, and you pay them directly (usually a few cents per guide, but use at your own
              risk).
            </li>
            <li>
              <strong>Sign in with Google:</strong> If a site admin has granted you access during the closed beta, you
              can use the built-in AI instead. Your photos pass through this site to reach the AI provider to identify
              the content being scanned, but they are never saved.
            </li>
            <li>
              <strong>Photos and history:</strong> Your photos are never saved. Finished guides stay available for 30
              days so you can revisit or share them, then they're automatically deleted. You can also delete any guide sooner
              from History.
            </li>
            <li>
              <strong>Who sees what:</strong> Your media scan history is connected to your Google account (or your
              current browser, if you're not signed in). The linked guide is public, but not publicly discoverable via
              search. Sharing a link lets anyone view that specific guide until it expires, and adds it to their own
              History list.
            </li>
            <li>
              <strong>Account info:</strong> If you sign in with Google, the site stores your name, email, profile
              picture link, last sign-in time, access status, and a count of how many AI requests you've made.
            </li>
            <li>
              <strong>Speed and feedback:</strong> To keep scans quick, the site records how long each scan took, which
              speed setting it used and whether it worked, but not who you are or what you scanned. If you rate a guide,
              your rating and comment are kept anonymously for 180 days so the site's admins can check that guide and
              improve the rest.
            </li>
            {analyticsId && (
              <li>
                <strong>Site statistics:</strong> The site uses Google Analytics to count visits and see which features
                get used. It never sends the address of a guide, what you scanned, or your key, and advertising features
                are turned off. Browsers set to “Do Not Track” or Global Privacy Control aren't counted.
              </li>
            )}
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
