// Single source of truth for the menu lists.
// (Before, the menu text and the number handler used DIFFERENT lists for
//  A/L Science and A/L Technology, so the wrong subject got searched.)

const OL_SUBJECTS = [
  "Mathematics",
  "Science",
  "English",
  "Sinhala",
  "History",
  "Buddhism",
  "Geography",
  "Health",
  "Art",
  "Tamil",
  "Civic Education",
  "Business & Accounting Studies",
  "ICT",
  "Music",
  "Dancing",
  "Drama & Theatre",
  "French",
  "German",
  "Japanese"
];

const AL_SUBJECTS = {
  Arts: [
    "Sinhala", "ICT", "English", "History", "Geography",
    "Political Science", "Economics", "Logic & Scientific Method",
    "Buddhist Civilization", "Greek & Roman Civilization", "Dancing",
    "Music", "Art", "Drama & Theatre", "Tamil", "French", "German", "Japanese"
  ],
  Commerce: ["Accounting", "Business Studies", "Economics", "Business Statistics", "ICT"],
  Science: ["Physics", "Chemistry", "Biology", "ICT"],
  Technology: [
    "Science for Technology",
    "Engineering Technology",
    "Bio Systems Technology",
    "ICT"
  ],
  Maths: ["Combined Mathematics", "Physics", "Chemistry", "ICT"]
};

const YEARS = [
  2027, 2026, 2025, 2024,
  2023, 2022, 2021, 2020,
  2019, 2018, 2017, 2016,
  2015, 2014, 2013, 2012,
  2011, 2010, 2009, 2008,
  2007, 2006, 2005, 2004,
  2003, 2002, 2001, 2000
];

const ALL_SUBJECTS = Array.from(
  new Set([...OL_SUBJECTS, ...Object.values(AL_SUBJECTS).flat()])
);

export { OL_SUBJECTS, AL_SUBJECTS, YEARS, ALL_SUBJECTS };
