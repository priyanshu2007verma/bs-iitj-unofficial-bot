export interface TriviaQuestion {
  id: string;
  category: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
}

export const TRIVIA_QUESTIONS: TriviaQuestion[] = [
  {
    id: 'iitj-01',
    category: 'IITJ & Campus',
    question: 'In which city is the permanent campus of IIT Jodhpur located?',
    options: ['Karwar (NH-65)', 'Ratanada', 'Residency Road', 'Mandore'],
    correctIndex: 0,
  },
  {
    id: 'iitj-02',
    category: 'IITJ & Campus',
    question: 'What is the full name of the annual techno-cultural fest of IIT Jodhpur?',
    options: ['Ignus', 'Techfest', 'Mood Indigo', 'Antaragni'],
    correctIndex: 0,
  },
  {
    id: 'iitj-03',
    category: 'IITJ & Campus',
    question: 'Which annual sports fest is hosted by IIT Jodhpur?',
    options: ['Varchas', 'Spardha', 'Udghosh', 'Aavhan'],
    correctIndex: 0,
  },
  {
    id: 'iitj-04',
    category: 'IITJ & Campus',
    question: 'What is the degree title of the online/hybrid undergraduate program at IIT Jodhpur?',
    options: [
      'BS in Applied AI & Data Science',
      'B.Tech in AI',
      'BCA in Data Science',
      'B.Sc in Computer Systems',
    ],
    correctIndex: 0,
  },
  {
    id: 'cs-01',
    category: 'Algorithms',
    question: 'What is the worst-case time complexity of binary search on a sorted array of size n?',
    options: ['O(log n)', 'O(n)', 'O(n log n)', 'O(1)'],
    correctIndex: 0,
  },
  {
    id: 'cs-02',
    category: 'Data Structures',
    question: 'Which data structure follows LIFO (Last In, First Out) ordering?',
    options: ['Queue', 'Stack', 'Min-Heap', 'Hash Table'],
    correctIndex: 1,
  },
  {
    id: 'cs-03',
    category: 'Databases',
    question: 'In PostgreSQL, which SQL clause locks selected rows against concurrent updates until transaction commit?',
    options: ['FOR UPDATE', 'LOCK TABLE', 'WITH HOLD', 'SERIALIZABLE'],
    correctIndex: 0,
  },
  {
    id: 'cs-04',
    category: 'Python & AI',
    question: 'Which Python library is primarily used for n-dimensional numerical array operations?',
    options: ['NumPy', 'Flask', 'BeautifulSoup', 'Pytest'],
    correctIndex: 0,
  },
  {
    id: 'cs-05',
    category: 'Machine Learning',
    question: 'Which activation function outputs values strictly between 0 and 1?',
    options: ['ReLU', 'Sigmoid', 'Tanh', 'Leaky ReLU'],
    correctIndex: 1,
  },
  {
    id: 'cs-06',
    category: 'Algorithms',
    question: 'Which graph traversal algorithm uses a Queue to explore vertices level by level?',
    options: ['Depth-First Search (DFS)', 'Breadth-First Search (BFS)', 'Dijkstra', 'Prim'],
    correctIndex: 1,
  },
  {
    id: 'cs-07',
    category: 'Operating Systems',
    question: 'Which condition is NOT one of the four Coffman conditions for deadlock?',
    options: ['Mutual Exclusion', 'Hold and Wait', 'Preemption Allowed', 'Circular Wait'],
    correctIndex: 2,
  },
  {
    id: 'cs-08',
    category: 'Networks',
    question: 'What is the standard default port for HTTPS traffic?',
    options: ['80', '22', '443', '8080'],
    correctIndex: 2,
  },
  {
    id: 'cs-09',
    category: 'Linear Algebra',
    question: 'What is the determinant of an identity matrix of any size n × n?',
    options: ['0', '1', 'n', '-1'],
    correctIndex: 1,
  },
  {
    id: 'cs-10',
    category: 'Probability',
    question: 'If two events A and B are independent, what is P(A ∩ B)?',
    options: ['P(A) + P(B)', 'P(A) × P(B)', 'P(A) / P(B)', '1 - P(A)'],
    correctIndex: 1,
  },
];

export function pickRandomTriviaQuestion(): TriviaQuestion {
  const index = Math.floor(Math.random() * TRIVIA_QUESTIONS.length);
  return TRIVIA_QUESTIONS[index]!;
}
